import type { Socket } from "node:net";
import {
  connectLocalServer,
  localSystem,
} from "../../../packages/local-server/src/local-server.ts";
import { CallError, ClientConnection, type Hello } from "@whaleshark/protocol";
import { serverApp } from "./app.ts";

export type ServerCheck =
  /** The hellos were exchanged and `ping` got a reply. */
  | { kind: "answers"; hello: Hello }
  /** The server's protocol major version differs from this program's. */
  | { kind: "incompatible"; hello: Hello }
  /** No server answered in time, or the connection failed or ended. */
  | { kind: "no_answer" };

/**
 * Connects to the socket as a client, exchanges hellos and calls `ping`. A server answers when
 * all of that happens within the time limit, counted from the start of the connection.
 */
export async function checkServer(
  dataDir: string,
  timeoutMs = 2000,
  system = localSystem(process.platform),
): Promise<ServerCheck> {
  const deadline = new AbortController();
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  try {
    const { signal } = deadline;
    const socket = await connectLocalServer(dataDir, system, { signal }).catch(() => undefined);
    if (!socket) return { kind: "no_answer" };
    return await ping(socket, signal);
  } finally {
    clearTimeout(timer);
  }
}

async function ping(socket: Socket, signal: AbortSignal): Promise<ServerCheck> {
  const client = new ClientConnection({
    app: { name: "whaleshark-status", version: serverApp.version },
    write: (bytes) => {
      if (!socket.destroyed) socket.write(bytes);
    },
    close: () => socket.destroy(),
  });
  socket.on("data", (chunk: Buffer) => client.receive(chunk));
  socket.on("error", () => {});
  socket.on("close", () => client.streamClosed());
  signal.addEventListener("abort", () => client.close(), { once: true });
  client.open();
  try {
    const hello = await client.ready;
    await client.call("ping");
    return { kind: "answers", hello };
  } catch (error) {
    if (error instanceof CallError && error.failure.kind === "ended") {
      const { end } = error.failure;
      if (end.kind === "incompatible") return { kind: "incompatible", hello: end.serverHello };
    }
    return { kind: "no_answer" };
  } finally {
    client.close();
    socket.destroy();
  }
}
