import {
  ServerConnection,
  type Carrier,
  type ServerEvent,
} from "../apps/desktop/src/server-connection";
import type { ConnectionState } from "../apps/desktop/src/server-state";
import type { ChosenServer } from "../apps/desktop/src/ssh/machines";
import { socketCarrier } from "../apps/desktop/src/socket-carrier";
import { readServer, type RequestOutcome } from "../apps/web/src/desktop/server";
import { createServerSource } from "../apps/web/src/sessions/server-source";

/*
  The desktop app against a real server, with no Electron: the main process's connection code on
  the real socket, and the web app's server source on it through an in-memory stand-in for the
  bridge that passes the same plain data the preload passes.
*/

const plain = <T>(value: T): T => structuredClone(value);

export function connectPage(connection: ChosenServer) {
  const stateListeners = new Set<(value: unknown) => void>();
  const eventListeners = new Set<(value: unknown) => void>();
  connection.attachPage({
    state: (state: ConnectionState) => {
      for (const listener of stateListeners) listener(plain(state));
    },
    event: (event: ServerEvent) => {
      for (const listener of eventListeners) listener(plain(event));
      connection.acknowledge(1);
    },
  });
  const outcomes = new Map<string, RequestOutcome[]>();
  const listen = (set: Set<(value: unknown) => void>, listener: (value: unknown) => void) => {
    set.add(listener);
    return () => set.delete(listener);
  };
  const server = readServer({
    getState: async () => plain(connection.state),
    request: async (method: unknown, params: unknown, options: unknown, machine: unknown) => {
      const outcome = plain(
        await connection.request(plain(method), plain(params), plain(options), machine),
      );
      const name = String(method);
      outcomes.set(name, [...(outcomes.get(name) ?? []), outcome as RequestOutcome]);
      return outcome;
    },
    upload: async (params: unknown, bytes: unknown, id: unknown, machine: unknown) =>
      plain(await connection.upload(plain(params), plain(bytes), id, machine)),
    dropUpload: (id: unknown, machine: unknown) => connection.dropUpload(id, machine),
    retry: () => connection.retry(),
    onStateChange: (listener: (value: unknown) => void) => listen(stateListeners, listener),
    onEvent: (listener: (value: unknown) => void) => listen(eventListeners, listener),
  });
  if (!server) throw new Error("The stand-in for the bridge is not a valid server part");
  return {
    source: createServerSource(server),
    server,
    outcomesOf: (method: string): readonly RequestOutcome[] => outcomes.get(method) ?? [],
  };
}

export function connectDesktop(socketPath: string) {
  let carrier: Carrier | undefined;
  const open = socketCarrier(socketPath);
  const connection = new ServerConnection({
    socket: socketPath,
    app: { name: "whaleshark-desktop", version: "0.0.0" },
    openCarrier: (events) => (carrier = open(events)),
  });
  const page = connectPage(connection);
  connection.start();
  return {
    connection,
    ...page,
    dropSocket: () => carrier?.close(),
    close: () => {
      page.source.close();
      connection.close();
    },
  };
}

export type Desktop = ReturnType<typeof connectDesktop>;

export async function until(condition: () => boolean, what: string, timeoutMs = 15_000) {
  const end = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export function status(desktop: Pick<Desktop, "source">) {
  const connection = desktop.source.getConnection();
  if (connection.source !== "server") throw new Error("Not a server source");
  return connection;
}

/** Waits until the source is live on a connection, and returns its number. */
export async function live(desktop: Pick<Desktop, "source">, after = 0): Promise<number> {
  await until(() => {
    const { state, live } = status(desktop);
    return state.state === "connected" && state.connection > after && live;
  }, `a live connection after connection ${after}`);
  const { state } = status(desktop);
  return state.state === "connected" ? state.connection : -1;
}
