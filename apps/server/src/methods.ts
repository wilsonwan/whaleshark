import type { EventData, EventName, MethodName, ParsedParams, Result } from "@whaleshark/protocol";
import type { Directory } from "./directory.ts";

/** What a handler can do on the connection its request came from. */
export interface Call {
  /** Sends an event to the client, as long as the connection is open. */
  sendEvent<N extends EventName>(name: N, data: EventData<N>): void;
  /**
   * Keeps a subscription to a stream for this connection. It ends the connection's earlier
   * subscription to the same stream, and is ended when the connection ends, or at once when this
   * call's reply cannot be sent. A handler that subscribes is synchronous, so that its reply is
   * written before any event the subscription sends.
   */
  subscribe(stream: string, unsubscribe: () => void): void;
}

/** A handler for each method in the protocol's method table, given its parsed params. */
export type Handlers = {
  [M in MethodName]: (params: ParsedParams<M>, call: Call) => Result<M> | Promise<Result<M>>;
};

/** The parts of the running server that the handlers read. */
export interface ServerParts {
  directory: Directory;
}

/** Builds the method handlers on the parts of a running server. */
export function createHandlers({ directory }: ServerParts): Handlers {
  return {
    ping: () => ({}),
    "directory.subscribe": (params, call) => {
      const subscription = directory.subscribe(params.cursor, (change) =>
        call.sendEvent("directory.changed", change),
      );
      call.subscribe("directory", subscription.unsubscribe);
      return subscription.result;
    },
  };
}
