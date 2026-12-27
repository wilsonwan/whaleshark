import type { ConnectionStatus, SourceMachine } from "./data";

export function ready(status: ConnectionStatus) {
  return (
    status.source === "sample" ||
    (status.live && !status.tooOld && status.state.state === "connected")
  );
}

export const connected = (machine: SourceMachine) => ready(machine.connection);

/** Whether the connected server has a feature. */
export function hasFeature(status: ConnectionStatus, feature: string): boolean {
  if (status.source === "sample") return true;
  return status.state.state === "connected" && status.state.features.includes(feature);
}

export function connectedForCleanup(connection: ConnectionStatus) {
  return connection.source === "sample" || (connection.state.machine !== null && connection.live);
}
