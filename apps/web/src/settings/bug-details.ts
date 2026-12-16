import type { ConnectionStatus } from "../sessions/data";
import { appVersionLabel } from "./app-version";

export interface DetailsConnection {
  name: string;
  connection: ConnectionStatus;
}

function serverLine({ name, connection }: DetailsConnection): string {
  if (connection.source !== "server") return `${name}: sample data`;
  const { state } = connection;
  if (state.state === "connected")
    return `${name}: server ${state.server.version}, protocol ${state.protocol}`;
  if (state.state === "incompatible")
    return `${name}: server ${state.server.version}, protocol ${state.serverProtocol}, incompatible`;
  return `${name}: ${state.state}`;
}

/** What a bug report needs to say about this app, its system and its connections, a line each. */
export function bugDetails(
  app: { version: string } | undefined,
  system: string,
  connections: readonly DetailsConnection[],
): string {
  return [
    `Whaleshark ${app ? appVersionLabel(app.version) : "in a browser"}`,
    `System: ${system}`,
    "Connections:",
    ...connections.map((entry) => `- ${serverLine(entry)}`),
  ].join("\n");
}
