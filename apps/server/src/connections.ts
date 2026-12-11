import type { Socket } from "node:net";
import { ServerConnection } from "./connection.ts";
import type { Handlers } from "./methods.ts";

/** The most connections the server serves at once. A connection over it is refused as busy. */
export const maxConnections = 256;

/** While a connection has more unsent output than this, the server stops reading from it. */
export const maxUnsentBytes = 1024 * 1024;

/** How long a closing connection may take to send what is left before it is cut. */
const closeGraceMs = 2000;

export interface PoolOptions {
  app: { name: string; version: string };
  log: (line: string) => void;
  /** The method handlers, given to every connection. */
  handlers: Handlers;
  /** Called with every error a connection's method or message handling throws. */
  escalate?: (error: unknown) => void;
}

/** The server's connections: each socket joined to its protocol logic. */
export class ConnectionPool {
  #options: PoolOptions;
  /** Every open socket, served or being refused. */
  #sockets = new Map<Socket, ServerConnection>();
  #served = 0;

  constructor(options: PoolOptions) {
    this.#options = options;
  }

  /** The connections being served, not counting those being refused. */
  get served(): number {
    return this.#served;
  }

  accept(socket: Socket): void {
    // A socket error ends only that connection, and is not logged.
    socket.on("error", () => {});
    const connection = new ServerConnection({
      app: this.#options.app,
      log: this.#options.log,
      handlers: this.#options.handlers,
      escalate: this.#options.escalate,
      io: {
        write: (bytes) => {
          if (socket.destroyed) return;
          socket.write(bytes);
          // Stop reading until the output drains, so that a client that does not read stalls
          // only itself.
          if (socket.writableLength > maxUnsentBytes) socket.pause();
        },
        unsentBytes: () => socket.writableLength,
        close: () => closeSocket(socket),
        destroy: () => socket.destroy(),
      },
    });
    this.#sockets.set(socket, connection);
    const serving = this.#served < maxConnections;
    if (serving) this.#served++;
    socket.on("close", () => {
      this.#sockets.delete(socket);
      if (serving) this.#served--;
      connection.closed();
    });
    if (!serving) {
      this.#options.log(`Refused a connection (busy): the server already has ${maxConnections}`);
      connection.refuseBusy(maxConnections);
      return;
    }
    socket.on("data", (chunk: Buffer) => connection.receive(chunk));
    socket.on("drain", () => {
      if (connection.state !== "closed") socket.resume();
    });
    connection.open();
  }

  /**
   * Sends `bye` with `stopping` to each client that has had its hello and has no output waiting,
   * then closes every connection at once. A client that does not read gets no bye and delays
   * nothing.
   */
  stop(): void {
    for (const [socket, connection] of this.#sockets) {
      connection.stop(!socket.destroyed && socket.writableLength === 0);
      socket.destroy();
    }
    this.#sockets.clear();
  }
}

/** Ends a socket after its output, and cuts it if the peer does not take that output in time. */
function closeSocket(socket: Socket): void {
  socket.end();
  // Read and discard whatever still arrives, so that the peer's close is seen.
  socket.removeAllListeners("data");
  socket.resume();
  const timer = setTimeout(() => socket.destroy(), closeGraceMs);
  timer.unref();
  socket.once("close", () => clearTimeout(timer));
}
