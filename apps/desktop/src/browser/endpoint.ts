import type { Socket } from "node:net";
import type { Readable } from "node:stream";
import { maxStreamData, type ForwardEndpoint } from "@whaleshark/protocol";

export function read(
  source: Readable,
  limit: number | undefined,
  done: (chunk: Buffer | null) => void,
) {
  function ready() {
    source.off("end", ready);
    source.off("readable", ready);
    if (source.destroyed && !source.readableEnded) return;
    if (source.readableEnded) return done(null);
    const bytes: unknown =
      limit === undefined ? source.read() : source.read(Math.min(limit, source.readableLength));
    if (Buffer.isBuffer(bytes)) return done(bytes);
    source.once("end", ready);
    source.once("readable", ready);
  }
  ready();
}

export function socketEndpoint(
  socket: Socket,
  live: () => boolean,
  reset: () => void,
  closed: () => void,
): ForwardEndpoint {
  return {
    readSize: maxStreamData,
    read(limit, done) {
      if (!live()) return reset();
      read(socket, limit, (data) => (live() ? done(data) : reset()));
    },
    write(data, done) {
      if (!live()) return reset();
      socket.write(data, (error) => (error || !live() ? reset() : done()));
    },
    end(done) {
      if (!live()) return reset();
      socket.end(done);
    },
    destroy() {
      socket.destroy();
      closed();
    },
  };
}
