import { once } from "node:events";
import { existsSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const gatePath = (home: string) => join(home, "load.sock");

export async function holdLoad(home = homedir()): Promise<void> {
  const path = gatePath(home);
  if (!existsSync(path)) return;
  const socket = connect(path);
  socket.resume();
  await once(socket, "end");
}

export async function loadGate(home: string, count = 1) {
  const sockets: Socket[] = [];
  let ready!: () => void;
  const held = new Promise<void>((resolve) => {
    ready = resolve;
  });
  const server = createServer((socket) => {
    sockets.push(socket);
    if (sockets.length === count) ready();
  });
  server.listen(gatePath(home));
  await once(server, "listening");
  function release() {
    if (!server.listening) return;
    server.close();
    for (const socket of sockets) socket.end();
  }
  return {
    held,
    release,
    get waiting() {
      return sockets.filter((socket) => !socket.destroyed).length;
    },
  };
}
