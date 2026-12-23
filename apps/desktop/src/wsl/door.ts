import { createServer, type Server, type Socket } from "node:net";
import type { ForwardEndpoint, ForwardHandle } from "@whaleshark/protocol";
import { appStream } from "../browser/streams";

/** Another one than in Linux: with mirrored networking, WSL and Windows share their ports. */
export const doorPort = 28222;
/** As many as the SSH server behind it takes. */
const maxConnections = 32;
/** One computer of the network then cannot keep the phones out. */
const maxPerAddress = 8;
/** The SSH server ends a connection that did not sign in, but it cannot see one that says nothing. */
const silentMs = 5_000;

export type DoorState = "closed" | "opening" | "open" | "port-taken" | "failed";

export interface DoorOptions {
  /** Undefined while the server in Linux is not connected. */
  through: () => ((endpoint: ForwardEndpoint) => ForwardHandle) | undefined;
  port?: number;
  /** The addresses of this computer that phones were given. A connection to another one ends. */
  own: () => readonly string[];
  log: (line: string) => void;
}

/** Takes connections on every network of this computer to the SSH server for phones in Linux. */
export class Door {
  #options: DoorOptions;
  #server?: Server;
  #sockets = new Map<Socket, string>();
  #opening?: Promise<DoorState>;
  state: DoorState = "closed";

  constructor(options: DoorOptions) {
    this.#options = options;
  }

  open(): Promise<DoorState> {
    if (this.#server && this.#opening) return this.#opening;
    const server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, (socket) =>
      this.#take(socket),
    );
    server.maxConnections = maxConnections;
    this.#server = server;
    this.state = "opening";
    this.#opening = new Promise((resolve) => {
      server.once("close", () => resolve(this.state));
      server.on("error", (error: NodeJS.ErrnoException) => {
        if (this.#server !== server) return;
        this.close();
        this.state = error.code === "EADDRINUSE" ? "port-taken" : "failed";
        this.#options.log(`The door for phones did not open (${error.code ?? "unknown"})`);
        resolve(this.state);
      });
      server.listen({ host: "0.0.0.0", port: this.#options.port ?? doorPort }, () => {
        if (this.#server !== server) return;
        this.state = "open";
        this.#options.log("The door for phones is open");
        resolve(this.state);
      });
    });
    return this.#opening;
  }

  /** Also ends the connections that came in through it. */
  close(): void {
    const server = this.#server;
    this.#server = undefined;
    this.#opening = undefined;
    if (this.state === "open") this.#options.log("The door for phones is closed");
    this.state = "closed";
    server?.close();
    for (const socket of this.#sockets.keys()) socket.destroy();
  }

  get port(): number | undefined {
    const address = this.#server?.address();
    return typeof address === "object" ? address?.port : undefined;
  }

  #take(socket: Socket): void {
    const through = this.#options.through();
    socket.on("error", () => socket.destroy());
    const from = socket.remoteAddress ?? "";
    const taken = [...this.#sockets.values()].filter((address) => address === from).length;
    if (
      !through ||
      taken >= maxPerAddress ||
      !this.#options.own().includes(socket.localAddress ?? "")
    ) {
      socket.destroy();
      return;
    }
    const abort = new AbortController();
    this.#sockets.set(socket, from);
    const silent = setTimeout(() => {
      if (socket.bytesRead === 0) socket.destroy();
    }, silentMs);
    socket.once("close", () => {
      clearTimeout(silent);
      this.#sockets.delete(socket);
      abort.abort();
    });
    socket.setNoDelay(true);
    void appStream(through, {
      socket,
      signal: abort.signal,
      current: () => !socket.destroyed,
      report: (status) => {
        if (status === "ok") return;
        this.#options.log(`A phone did not reach the SSH server in Linux (${status})`);
        socket.destroy();
      },
    }).catch(() => socket.destroy());
  }
}
