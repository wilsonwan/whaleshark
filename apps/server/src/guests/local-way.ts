import { createServer, type Server } from "node:net";
import type { Entrance } from "./door.ts";

/** The way in for a browser on this computer. */
export class LocalWay {
  readonly #server: Server;

  constructor(entrance: Entrance) {
    this.#server = createServer({ noDelay: true }, (socket) => {
      if (!entrance.arrived(socket, socket.remoteAddress ?? "")) socket.resetAndDestroy();
    });
  }

  get port(): number | undefined {
    const address = this.#server.address();
    return typeof address === "object" && address !== null ? address.port : undefined;
  }

  /** Listens on this computer only. 0 takes a port that is free. */
  async listen(port: number): Promise<number> {
    const { port: before } = this;
    if (before !== undefined) return before;
    await new Promise<void>((resolve, reject) => {
      this.#server.once("error", reject);
      this.#server.listen({ host: "127.0.0.1", port }, () => {
        this.#server.off("error", reject);
        resolve();
      });
    });
    const { port: now } = this;
    if (now === undefined) throw new Error("The guest links have no port");
    return now;
  }

  close(): void {
    if (this.#server.listening) this.#server.close();
  }
}

export const localOrigin = (port: number) => `http://127.0.0.1:${port}`;
