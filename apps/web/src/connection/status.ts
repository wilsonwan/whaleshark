import type { ConnectionStatus } from "../sessions/data";

/** The colour a connection's dot shows. */
export type ConnectionTone = "sample" | "connected" | "trying" | "failed";

/** A connection state in words, for the Connections button and page, with its dot's colour. */
export function connectionSummary(status: ConnectionStatus): {
  text: string;
  tone: ConnectionTone;
} {
  if (status.source === "sample") return { text: "Sample data", tone: "sample" };
  const { state } = status;
  switch (state.state) {
    case "connecting":
      return { text: "Connecting", tone: "trying" };
    case "connected":
      if (status.tooOld) return { text: "Server needs an update", tone: "failed" };
      return {
        text: status.machine ? `Connected to ${status.machine}` : "Connected",
        tone: "connected",
      };
    case "not-running":
      return state.connectedBefore
        ? { text: "Reconnecting", tone: "trying" }
        : { text: "Server not running", tone: "failed" };
    case "unavailable":
      return state.connectedBefore
        ? { text: "Reconnecting", tone: "trying" }
        : { text: "Cannot reach the server", tone: "failed" };
    case "incompatible":
      return { text: "Server incompatible", tone: "failed" };
  }
}

/** The dot's class for each tone, from the design tokens. */
export const toneDot: Record<ConnectionTone, string> = {
  sample: "bg-subtle",
  connected: "bg-done",
  trying: "bg-appr-badge-fg",
  failed: "bg-error",
};

/** Which side to update when the majors differ: the one with the lower major. */
export function sideToUpdate(serverProtocol: number, appProtocol: number): "server" | "app" {
  return serverProtocol < appProtocol ? "server" : "app";
}
