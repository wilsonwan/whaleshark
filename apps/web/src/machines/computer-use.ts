import type { ComputerUse } from "@whaleshark/protocol";
import type { ConnectionStatus } from "../sessions";

const warnings = new WeakMap<ConnectionStatus, string>();

export function warningWords(reading: ComputerUse) {
  if (reading.lowDisk && reading.lowMemory) return "Disk and memory almost full";
  if (reading.lowDisk) return "Disk almost full";
  if (reading.lowMemory) return "Memory almost full";
  return undefined;
}

export function rememberWarning(connection: ConnectionStatus, warning: string | undefined) {
  if (warning) warnings.set(connection, warning);
  else warnings.delete(connection);
}

export function computerWarning(connection: ConnectionStatus | undefined) {
  return connection && warnings.get(connection);
}
