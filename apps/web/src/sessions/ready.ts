import type { ConnectionStatus } from "./data";

export function ready(status: ConnectionStatus) {
  return (
    status.source === "sample" ||
    (status.live && !status.tooOld && status.state.state === "connected")
  );
}
