import { connect } from "node:net";
import { CallError, ClientConnection, type Hello } from "@whaleshark/protocol";
import { serverApp } from "./app.ts";

/** What checking the server on a socket found. */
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
export async function checkServer(socketPath: string, timeoutMs = 2000): Promise<ServerCheck> {
  const socket = connect(socketPath);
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
  const timer = setTimeout(() => client.close(), timeoutMs);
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
    clearTimeout(timer);
    client.close();
    socket.destroy();
  }
}
