import { devicesFeature } from "@whaleshark/protocol";
import { useConnection } from "../sessions";

/** Whether the server shows devices. Undefined while the app is not connected to it. */
export function useShowsDevices(): boolean | undefined {
  const status = useConnection();
  if (status.source === "sample") return false;
  return status.state.state === "connected"
    ? status.state.features.includes(devicesFeature)
    : undefined;
}
