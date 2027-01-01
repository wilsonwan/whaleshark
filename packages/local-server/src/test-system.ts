import { createServer, type Socket } from "node:net";
import { duplexPair } from "node:stream";
import { failure, type LocalSystem } from "./system.ts";

export function standIn(platform: NodeJS.Platform = "win32") {
  const records = new Map<string, { id: string; text: string }>();
  const listeners = new Map<string, (socket: Socket) => void>();
  let next = 0;
  const system: LocalSystem = {
    platform,
    realpath: (path) => path,
    files: {
      read(path) {
        const record = records.get(path);
        if (!record) throw failure("ENOENT");
        return record;
      },
      write(path, text) {
        if (records.has(path)) throw failure("EEXIST");
        const id = String(++next);
        records.set(path, { id, text });
        return id;
      },
      rename(from, to) {
        records.set(to, system.files.read(from));
        records.delete(from);
      },
      remove(path) {
        records.delete(path);
      },
    },
    async listen(path, accept) {
      if (listeners.has(path)) throw failure("EADDRINUSE");
      listeners.set(path, accept);
      const server = createServer();
      server.close = (done) => {
        if (listeners.get(path) === accept) listeners.delete(path);
        server.emit("close");
        done?.();
        return server;
      };
      return server;
    },
    connect(path) {
      const accept = listeners.get(path);
      if (!accept) throw failure("ECONNREFUSED");
      const [client, server] = duplexPair() as [Socket, Socket];
      queueMicrotask(() => {
        accept(server);
        client.emit("connect");
      });
      return client;
    },
  };
  return { system, records, listeners };
}
