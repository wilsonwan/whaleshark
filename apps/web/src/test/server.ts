import type { Entity, MethodName, Params } from "@whaleshark/protocol";
import { vi } from "vite-plus/test";
import type {
  DesktopServer,
  RequestOptions,
  RequestOutcome,
  ServerEventMessage,
  ServerState,
} from "../desktop/server";

export const socket = "~/.whaleshark/server.sock";

/** The fields every state carries for this computer's server. */
export const onLocal = { socket, machine: "local" } as const;

export function connectedState(
  connection: number,
  version = "0.0.0",
  features: string[] = [],
  machineId = "local",
): ServerState {
  return {
    state: "connected",
    connection,
    server: { name: "whaleshark-server", version },
    protocol: 1,
    features,
    socket,
    machine: machineId,
  };
}

export function machine(name: string, seq: number, id = "machine-1"): Entity {
  return { kind: "machine", id, seq, data: { name } };
}

interface PendingRequest {
  method: MethodName;
  params: unknown;
  options?: RequestOptions;
  resolve: (outcome: RequestOutcome) => void;
}

/** A `server` part as the web app sees it once read: the test drives states, events and replies. */
export function fakeServer(initial: ServerState = { state: "connecting", ...onLocal }) {
  let state = initial;
  const stateListeners = new Set<(state: ServerState) => void>();
  const eventListeners = new Set<(event: ServerEventMessage) => void>();
  const requests: PendingRequest[] = [];
  const retry = vi.fn();
  const server: DesktopServer = {
    getState: async () => state,
    request: <M extends MethodName>(method: M, params: Params<M>, options?: RequestOptions) =>
      new Promise<RequestOutcome<M>>((resolve) => {
        requests.push({
          method,
          params,
          ...(options === undefined ? {} : { options }),
          resolve: resolve as (outcome: RequestOutcome) => void,
        });
      }),
    retry: () => retry(),
    onStateChange: (listener) => {
      stateListeners.add(listener);
      return () => stateListeners.delete(listener);
    },
    onEvent: (listener) => {
      eventListeners.add(listener);
      return () => eventListeners.delete(listener);
    },
  };
  return {
    server,
    requests,
    /** Called on each "Try again". */
    retry,
    setState(next: ServerState) {
      state = next;
      for (const listener of stateListeners) listener(next);
    },
    emit(event: ServerEventMessage) {
      for (const listener of eventListeners) listener(event);
    },
    /** A `directory.changed` event. */
    changed(
      connection: number,
      epoch: string,
      previous: number,
      seq: number,
      entities: Entity[] = [],
    ) {
      this.emit({
        kind: "event",
        connection,
        name: "directory.changed",
        data: { epoch, previous, seq, entities },
      });
    },
    /** Replies to the oldest request still waiting. */
    reply(outcome: RequestOutcome) {
      const request = requests.shift();
      if (!request) throw new Error("No request is waiting");
      request.resolve(outcome);
    },
    /** Replies to the oldest request still waiting for the method. */
    replyTo<M extends MethodName>(method: M, outcome: RequestOutcome<M>) {
      const index = requests.findIndex((request) => request.method === method);
      if (index === -1) throw new Error(`No ${method} request is waiting`);
      const [request] = requests.splice(index, 1);
      request!.resolve(outcome as RequestOutcome);
    },
    /** The methods of the requests still waiting, oldest first. */
    waiting() {
      return requests.map((request) => request.method);
    },
    subscribed(
      connection: number,
      result: { epoch: string; seq: number; reset: boolean; entities: Entity[] },
    ) {
      this.replyTo("directory.subscribe", { outcome: "result", connection, result });
    },
  };
}

export type FakeServer = ReturnType<typeof fakeServer>;
