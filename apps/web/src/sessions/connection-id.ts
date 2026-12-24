import type { ConnectionStatus } from "./data";

/** Tells one connection from the next. Null while there is none. */
export function connectionId(status: ConnectionStatus) {
  return status.source === "sample"
    ? 0
    : status.live && status.state.state === "connected"
      ? status.state.connection
      : null;
}
