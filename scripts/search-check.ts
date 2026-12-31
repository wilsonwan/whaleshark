import { connectLocalServer, localSystem } from "../packages/local-server/src/local-server.ts";
import { ClientConnection } from "../packages/protocol/src/index.ts";
import { serverApp } from "../apps/server/src/app.ts";

/** Throws unless the server finds words, which needs its search thread and SQLite's full text search. */
export async function checkSearch(dataDir: string, ms: number): Promise<void> {
  const until = performance.now() + ms;
  const socket = await connectLocalServer(dataDir, localSystem(process.platform), {
    timeoutMs: ms,
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const client = new ClientConnection({
      app: { name: "whaleshark-bundle-check", version: serverApp.version },
      write: (bytes) => {
        if (!socket.destroyed) socket.write(bytes);
      },
      close: () => socket.end(),
    });
    const failed = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(
        () => reject(new Error(`The search gave no answer in ${ms} ms`)),
        Math.max(0, until - performance.now()),
      );
      socket.once("error", reject);
    });
    socket.on("data", (chunk: Buffer) => client.receive(chunk));
    client.open();
    const { complete } = await Promise.race([
      failed,
      client.call("sessions.search", { query: "whale 鯨" }),
    ]);
    if (!complete) throw new Error("The search did not read an empty server to its end");
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}
