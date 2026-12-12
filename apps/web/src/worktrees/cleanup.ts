import { useMachines } from "../machines/context";
import type { ConnectionStatus, SessionSource } from "../sessions/data";

export interface CleanupTarget {
  source: SessionSource;
  connection: ConnectionStatus;
}

export function connected(connection: ConnectionStatus) {
  return connection.source === "sample" || (connection.state.machine !== null && connection.live);
}

export function useCleanupMachine(connection: ConnectionStatus): string {
  const { machines } = useMachines();
  if (connection.source === "sample") return "Sample data";
  const { machine } = connection.state;
  if (machine === null) return "No machine";
  return (
    machines.find((item) => item.id === machine)?.name ??
    connection.machine ??
    (machine === "local" ? "This computer" : machine)
  );
}
