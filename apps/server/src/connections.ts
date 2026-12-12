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
 * that holds the most, and repeats until the total is below it. Bytes that many connections wait
 * for are held once, so they count once.
 */
export const maxTotalHeldBytes = 256 * 1024 * 1024;

/** How long a closing connection may take to send what is left before it is cut. */
const closeGraceMs = 2000;

export interface PoolOptions {
  app: { name: string; version: string };
  log: (line: string) => void;
  /** The method handlers, given to every connection. */
  handlers: Handlers;
  /** Called with every error a connection's method or message handling throws. */
  escalate?: (error: unknown) => void;
  /** The most output held for all connections together: `maxTotalHeldBytes` unless a test says. */
  maxHeldBytes?: number;
}

/** The size of the pieces in which small messages are joined while they wait. */
export const outputChunkBytes = 64 * 1024;

/** Bytes the server holds for one or more connections, with how many hold them. */
interface Piece {
  readonly bytes: Uint8Array;
  holders: number;
}

/** One connection's hold on a piece. Released once, whatever releases it. */
interface Hold {
  readonly piece: Piece;
  released: boolean;
  stream?: number;
}

/**
 * The output the server holds for all connections together. The same bytes written to many
 * connections, such as one encoded event, are held once, so they count once, until the last
 * connection that waits for them has sent them or is gone.
 */
export class HeldOutput {
  #pieces = new WeakMap<Uint8Array, Piece>();
  #bytes = 0;

  /** The bytes held. */
  get bytes(): number {
    return this.#bytes;
  }

  hold(bytes: Uint8Array): Hold {
    let piece = this.#pieces.get(bytes);
    if (piece === undefined) {
      piece = { bytes, holders: 0 };
      this.#pieces.set(bytes, piece);
    }
    if (piece.holders === 0) this.#bytes += bytes.length;
    piece.holders++;
    return { piece, released: false };
  }

  release(hold: Hold): void {
    if (hold.released) return;
    hold.released = true;
    const piece = hold.piece;
    piece.holders--;
    if (piece.holders > 0) return;
    this.#bytes -= piece.bytes.length;
    this.#pieces.delete(piece.bytes);
  }
}

/**
 * What a connection writes, joined into one write per turn of the event loop. Small messages are
 * each a buffer of their own: written one by one to a socket that does not drain, each would stay
 * a buffer and a write request of its own. So small messages are joined into pieces of 64 KiB,
 * and while the socket waits to drain, output waits here and goes out on the drain. A message of
 * 64 KiB or more is not copied: it waits as it is, so that one event sent to many connections is
 * held once. Every piece is held in `held` until the socket has sent it or the output is gone.
 */
export class Output {
  #socket: Socket;
  #held: HeldOutput;
  /** Pieces ready to write, in order. */
  #chunks: Hold[] = [];
  /** Small messages after the pieces, not yet joined. */
  #tail: Hold[] = [];
  #tailBytes = 0;
  #queuedBytes = 0;
  /** Pieces written to the socket and not yet sent by it. */
  #writing = new Set<Hold>();
  #writingBytes = 0;
  onProgress?: () => void;

  #scheduled = false;
  #discarded = false;

  constructor(socket: Socket, held: HeldOutput) {
    this.#socket = socket;
    this.#held = held;
  }

  /** Counts each piece through its write callback, even if writableLength already fell. */
  get pending(): number {
    return this.#queuedBytes + this.#writingBytes;
  }

  /** The bytes written and not yet sent: those waiting here and those in the socket's buffer. */
  get unsent(): number {
    return this.#queuedBytes + (this.#socket.destroyed ? 0 : this.#socket.writableLength);
  }

  discardStream(stream: number, removed: (size: number, behind: number) => void): void {
    let behind = this.#queuedBytes;
    this.#chunks = this.#chunks.filter((hold) => {
      const size = hold.piece.bytes.length;
      behind -= size;
      if (hold.stream !== stream) return true;
      this.#held.release(hold);
      this.#queuedBytes -= size;
      removed(size, behind);
      return false;
    });
  }

  write(bytes: Uint8Array, stream?: number): void {
    if (this.#discarded || this.#socket.destroyed) return;
    const hold = this.#held.hold(bytes);
    this.#queuedBytes += bytes.length;
    if (stream !== undefined || bytes.length >= outputChunkBytes) {
      hold.stream = stream;
      this.#join();
      this.#chunks.push(hold);
    } else {
      this.#tail.push(hold);
      this.#tailBytes += bytes.length;
      if (this.#tailBytes >= outputChunkBytes) this.#join();
    }
    if (this.#scheduled) return;
    this.#scheduled = true;
    setImmediate(() => {
      this.#scheduled = false;
      this.flush();
    });
  }

  /**
   * Writes what waits to the socket, unless the socket waits to drain: then it goes out on the
   * drain. With `force` it goes out at once, for a connection that closes.
   */
  flush(force = false): void {
    const socket = this.#socket;
    if (this.#discarded) return;
    if (socket.destroyed) {
      this.discard();
      return;
    }
    if (this.#queuedBytes > 0 && (force || !socket.writableNeedDrain)) {
      this.#join();
      const chunks = this.#chunks;
      this.#chunks = [];
      this.#queuedBytes = 0;
      for (const hold of chunks) {
        this.#writing.add(hold);
        this.#writingBytes += hold.piece.bytes.length;
        socket.write(hold.piece.bytes, () => this.#sent(hold));
      }
    }
    // Stop reading until the output drains, so that a client that does not read stalls only
    // itself.
    if (this.unsent > maxUnsentBytes) socket.pause();
  }

  /**
   * Lets go of everything this output holds, for a connection that is cut or whose socket closed.
   * Nothing is written after.
   */
  discard(): void {
    this.#discarded = true;
    for (const hold of [...this.#chunks, ...this.#tail, ...this.#writing]) this.#held.release(hold);
    this.#chunks = [];
    this.#tail = [];
    this.#writing.clear();
    this.#writingBytes = 0;
    this.onProgress = undefined;
    this.#tailBytes = 0;
    this.#queuedBytes = 0;
  }

  #sent(hold: Hold): void {
    if (!this.#writing.delete(hold)) return;
    this.#writingBytes -= hold.piece.bytes.length;
    this.#held.release(hold);
    this.onProgress?.();
  }

  /** Joins the small messages not yet joined into one piece of this connection's own. */
  #join(): void {
    const tail = this.#tail;
    if (tail.length === 0) return;
    if (tail.length === 1) {
      this.#chunks.push(tail[0] as Hold);
    } else {
      const joined = Buffer.concat(
        tail.map((hold) => hold.piece.bytes),
        this.#tailBytes,
      );
      this.#chunks.push(this.#held.hold(joined));
      for (const hold of tail) this.#held.release(hold);
    }
    this.#tail = [];
    this.#tailBytes = 0;
  }
}

/** The server's connections: each socket joined to its protocol logic. */
export class ConnectionPool {
  #options: PoolOptions;
  /** Every open socket, served or being refused, with its connection and its output. */
  #sockets = new Map<Socket, { connection: ServerConnection; output: Output }>();
  #held = new HeldOutput();
  #served = 0;

  constructor(options: PoolOptions) {
    this.#options = options;
  }

  /** The connections being served, not counting those being refused. */
  get served(): number {
    return this.#served;
  }

  /** The bytes the server holds for the unsent output of every connection, each counted once. */
  get heldBytes(): number {
    return this.#held.bytes;
  }

  accept(socket: Socket): void {
    // A socket error ends only that connection, and is not logged.
    socket.on("error", () => {});
    const output = new Output(socket, this.#held);
    const connection = new ServerConnection({
      app: this.#options.app,
      log: this.#options.log,
      handlers: this.#options.handlers,
      escalate: this.#options.escalate,
      io: {
        blocked: () => socket.writableNeedDrain,
        discardStream: (stream, removed) => output.discardStream(stream, removed),
        write: (bytes, stream) => {
          output.write(bytes, stream);
          this.#limitTotal();
        },
        unsentBytes: () => output.unsent,
        pendingBytes: () => output.pending,
        close: () => {
          output.flush(true);
          closeSocket(socket);
        },
        destroy: () => {
          output.discard();
          socket.destroy();
        },
      },
    });
    output.onProgress = () => connection.drained();
    this.#sockets.set(socket, { connection, output });
    const serving = this.#served < maxConnections;
    if (serving) this.#served++;
    socket.on("close", () => {
      this.#sockets.delete(socket);
      output.discard();
      if (serving) this.#served--;
      connection.closed();
    });
    if (!serving) {
      this.#options.log(`Refused a connection (busy): the server already has ${maxConnections}`);
      connection.refuseBusy(maxConnections);
      return;
    }
    socket.once("end", () => connection.closed());
    socket.on("data", (chunk: Buffer) => connection.receive(chunk));
    socket.on("drain", () => {
      output.flush();
      connection.drained();
      if (connection.state !== "closed" && output.unsent <= maxUnsentBytes) socket.resume();
    });
    connection.open();
  }

  /**
   * While the bytes held for the output of every connection are above their limit, cuts the
   * connection with the most unsent output. Each cut logs one line.
   */
  #limitTotal(): void {
    const limit = this.#options.maxHeldBytes ?? maxTotalHeldBytes;
    for (;;) {
      const total = this.#held.bytes;
      if (total <= limit) return;
      let largest: { socket: Socket; connection: ServerConnection; output: Output } | undefined;
      let most = 0;
      let next = 0;
      for (const [socket, { connection, output }] of this.#sockets) {
        const unsent = output.unsent;
        if (largest === undefined || unsent > most) {
          largest = { socket, connection, output };
          next = most;
          most = unsent;
        } else if (unsent > next) {
          next = unsent;
        }
      }
      if (largest === undefined) return;
      // The socket leaves the count at once, and lets go of what it held; its close event comes
      // later.
      this.#sockets.delete(largest.socket);
      largest.output.discard();
      largest.connection.cut(
        `its unsent output of ${most} bytes was the most, the next being ${next} bytes, when the output held for all connections, ${total} bytes, passed ${limitText(limit)}`,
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
      const canWrite = !socket.destroyed && output.unsent === 0;
      connection.stop(canWrite);
      output.flush(canWrite);
      socket.destroy();
    }
    this.#sockets.clear();
  }
}

/** A limit for a log line: in MiB when it is whole MiB, as 256 MiB is. */
function limitText(bytes: number): string {
  const mib = 1024 * 1024;
  return bytes % mib === 0 ? `${bytes / mib} MiB` : `${bytes} bytes`;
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
