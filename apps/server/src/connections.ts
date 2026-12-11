import type { Socket } from "node:net";
import { ServerConnection } from "./connection.ts";
import type { Handlers } from "./methods.ts";

/** The most connections the server serves at once. A connection over it is refused as busy. */
export const maxConnections = 256;

/** While a connection has more unsent output than this, the server stops reading from it. */
export const maxUnsentBytes = 1024 * 1024;

/**
 * The most unsent output the server holds for all connections together. Each connection is bound
 * by its own limit, but many stalled connections add up: past this, the server cuts the connection
 * that holds the most, and repeats until the total is below it.
 */
export const maxTotalUnsentBytes = 256 * 1024 * 1024;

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

/**
 * What a connection writes, joined into one write per turn of the event loop. Each message is its
 * own small buffer: written one by one to a socket that does not drain, each would stay a buffer
 * and a write request of its own. Joined, what is held for a stalled connection stays close to
 * its bytes: at most the bytes waiting here, a copy of them while they are joined, and the
 * socket's buffer.
 */
export class Output {
  #socket: Socket;
  #queued: Uint8Array[] = [];
  #queuedBytes = 0;
  #scheduled = false;

  constructor(socket: Socket) {
    this.#socket = socket;
  }

  /** The bytes written and not yet sent: those waiting here and those in the socket's buffer. */
  get unsent(): number {
    return this.#queuedBytes + (this.#socket.destroyed ? 0 : this.#socket.writableLength);
  }

  write(bytes: Uint8Array): void {
    if (this.#socket.destroyed) return;
    this.#queued.push(bytes);
    this.#queuedBytes += bytes.length;
    if (this.#scheduled) return;
    this.#scheduled = true;
    setImmediate(() => this.flush());
  }

  /** Writes what waits to the socket, as one write. */
  flush(): void {
    this.#scheduled = false;
    if (this.#queuedBytes === 0) return;
    const parts = this.#queued;
    const bytes = this.#queuedBytes;
    this.#queued = [];
    this.#queuedBytes = 0;
    const socket = this.#socket;
    if (socket.destroyed) return;
    socket.write(parts.length === 1 ? (parts[0] as Uint8Array) : Buffer.concat(parts, bytes));
    // Stop reading until the output drains, so that a client that does not read stalls only
    // itself.
    if (socket.writableLength > maxUnsentBytes) socket.pause();
  }

  /** Drops what waits, for a connection that is cut. */
  drop(): void {
    this.#queued = [];
    this.#queuedBytes = 0;
  }
}

/** The server's connections: each socket joined to its protocol logic. */
export class ConnectionPool {
  #options: PoolOptions;
  /** Every open socket, served or being refused, with its connection and its output. */
  #sockets = new Map<Socket, { connection: ServerConnection; output: Output }>();
  #served = 0;

  constructor(options: PoolOptions) {
    this.#options = options;
  }

  /** The connections being served, not counting those being refused. */
  get served(): number {
    return this.#served;
  }

  /** The unsent output of every open connection together. */
  get unsentBytes(): number {
    let total = 0;
    for (const { output } of this.#sockets.values()) total += output.unsent;
    return total;
  }

  accept(socket: Socket): void {
    // A socket error ends only that connection, and is not logged.
    socket.on("error", () => {});
    const output = new Output(socket);
    const connection = new ServerConnection({
      app: this.#options.app,
      log: this.#options.log,
      handlers: this.#options.handlers,
      escalate: this.#options.escalate,
      io: {
        write: (bytes) => {
          output.write(bytes);
          this.#limitTotal();
        },
        unsentBytes: () => output.unsent,
        close: () => {
          output.flush();
          closeSocket(socket);
        },
        destroy: () => {
          output.drop();
          socket.destroy();
        },
      },
    });
    this.#sockets.set(socket, { connection, output });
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
   * While the unsent output of every connection together is above its limit, cuts the connection
   * that holds the most. Each cut logs one line.
   */
  #limitTotal(): void {
    for (;;) {
      let total = 0;
      let largest: { socket: Socket; connection: ServerConnection; unsent: number } | undefined;
      for (const [socket, { connection, output }] of this.#sockets) {
        const unsent = output.unsent;
        total += unsent;
        if (largest === undefined || unsent > largest.unsent) {
          largest = { socket, connection, unsent };
        }
      }
      if (total <= maxTotalUnsentBytes || largest === undefined) return;
      // The socket leaves the count at once; its close event comes later.
      this.#sockets.delete(largest.socket);
      largest.connection.cut(
        `its unsent output of ${largest.unsent} bytes was the most when the unsent output of all connections, ${total} bytes, passed ${maxTotalUnsentBytes / (1024 * 1024)} MiB`,
      );
      // Should the connection already have been closed, the socket is cut here all the same.
      largest.socket.destroy();
    }
  }

  /**
   * Sends `bye` with `stopping` to each client that has had its hello and has no output waiting,
   * then closes every connection at once. A client that does not read gets no bye and delays
   * nothing.
   */
  stop(): void {
    for (const [socket, { connection, output }] of this.#sockets) {
      output.flush();
      connection.stop(!socket.destroyed && socket.writableLength === 0);
      output.flush();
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
