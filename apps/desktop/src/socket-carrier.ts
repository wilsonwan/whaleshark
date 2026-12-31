import { lstat } from "node:fs";
import type { Socket } from "node:net";
import {
  connectLocalServer,
  endpointPath,
  errorCode,
  localSystem,
  maxSocketPathBytes,
} from "../../../packages/local-server/src/local-server.ts";
import type { Carrier, CarrierEvents, OpenCarrier } from "./server-connection";

export { maxSocketPathBytes };

/**
  A refused connection on a file that is not a socket is reported as `ENOTSOCK`, since Linux
  refuses both alike. The socket file is never created or removed here.
*/
export function socketCarrier(
  dataDir: string,
  displayPath?: string,
  system = localSystem(process.platform),
): OpenCarrier {
  const path = endpointPath(dataDir, system.platform);
  const shown = displayPath ?? path;
  return (events: CarrierEvents): Carrier => {
    const opening = new AbortController();
    const { signal } = opening;
    let socket: Socket | undefined;
    const pending: Uint8Array[] = [];
    let queued = 0;
    void connectLocalServer(dataDir, system, { signal }).then(
      (line) => {
        if (signal.aborted) return void line.destroy();
        socket = line;
        line.on("drain", () => events.drained?.());
        line.on("data", (chunk: Buffer) => events.data(chunk));
        line.on("error", () => {});
        line.once("close", () => events.closed());
        for (const bytes of pending) line.write(bytes);
        pending.length = 0;
        queued = 0;
        events.connected();
      },
      (error: unknown) => {
        if (signal.aborted) return;
        pending.length = 0;
        queued = 0;
        const code = errorCode(error);
        const failure = { code, message: `Cannot connect to ${shown} (${code})` };
        if (system.platform === "win32") return events.failed(failure);
        if (code === "ENAMETOOLONG")
          return events.failed({
            code,
            message: `The socket path ${shown} is too long: ${Buffer.byteLength(path)} bytes, over the system's limit of ${maxSocketPathBytes}`,
          });
        if (code !== "ECONNREFUSED") return events.failed(failure);
        lstat(path, (statError, stats) => {
          if (signal.aborted) return;
          events.failed(
            !statError && !stats.isSocket()
              ? { code: "ENOTSOCK", message: `${shown} is not a socket` }
              : failure,
          );
        });
      },
    );
    return {
      unsentBytes: () => socket?.writableLength ?? queued,
      write: (bytes) => {
        if (signal.aborted) return;
        if (socket) {
          if (!socket.destroyed) socket.write(bytes);
        } else {
          pending.push(bytes);
          queued += bytes.byteLength;
        }
      },
      close: () => {
        opening.abort();
        pending.length = 0;
        queued = 0;
        socket?.destroy();
      },
    };
  };
}
