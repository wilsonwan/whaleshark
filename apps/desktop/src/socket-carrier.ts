import { lstat } from "node:fs";
import { connect } from "node:net";
import type { Carrier, CarrierEvents, OpenCarrier } from "./server-connection";

/** Linux keeps a socket path in 108 bytes, one of them the terminating zero. */
export const maxSocketPathBytes = 107;

/**
  Opens a Unix socket with Node's `net` module. A refused connection on a file that is not a
  socket is reported as `ENOTSOCK`, since Linux refuses both alike. The socket file is never
  created or removed here.
*/
export function socketCarrier(path: string, displayPath = path): OpenCarrier {
  return (events: CarrierEvents): Carrier => {
    let closed = false;
    const length = Buffer.byteLength(path);
    if (length > maxSocketPathBytes) {
      queueMicrotask(() => {
        if (closed) return;
        events.failed({
          code: "ENAMETOOLONG",
          message: `The socket path ${displayPath} is too long: ${length} bytes, over the system's limit of ${maxSocketPathBytes}`,
        });
      });
      return { write: () => {}, unsentBytes: () => 0, close: () => void (closed = true) };
    }
    let connected = false;
    const socket = connect(path);
    socket.on("connect", () => {
      connected = true;
      events.connected();
    });
    socket.on("drain", () => events.drained?.());
    socket.on("data", (chunk: Buffer) => events.data(chunk));
    socket.on("error", (error: NodeJS.ErrnoException) => {
      // After connecting, `close` follows and reports the end.
      if (connected || closed) return;
      const failure = { code: error.code, message: error.message };
      if (error.code !== "ECONNREFUSED") return events.failed(failure);
      lstat(path, (statError, stats) => {
        if (closed) return;
        events.failed(
          !statError && !stats.isSocket()
            ? { code: "ENOTSOCK", message: `${displayPath} is not a socket` }
            : failure,
        );
      });
    });
    socket.on("close", () => {
      if (connected) events.closed();
    });
    return {
      unsentBytes: () => socket.writableLength,
      write: (bytes) => {
        if (!socket.destroyed) socket.write(bytes);
      },
      close: () => {
        closed = true;
        socket.destroy();
      },
    };
  };
}
