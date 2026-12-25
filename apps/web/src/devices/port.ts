import { useEffect, useMemo, useState } from "react";
import type { DeviceList } from "@whaleshark/protocol";
import { connectionId, hasFeature, useConnection, type Outcome } from "../sessions";
import { useDeviceSource } from "./context";
import type { DevicePort } from "./source";

type Feature = Parameters<typeof hasFeature>[1];

/** The devices of the server while it has `feature` and they are wanted. */
export function useDevicePort(feature: Feature, isWanted = true): DevicePort | undefined {
  const source = useDeviceSource();
  const status = useConnection();
  const connection = connectionId(status);
  const isOffered = isWanted && hasFeature(status, feature);
  return useMemo(
    () => (source && connection !== null && isOffered ? source(connection) : undefined),
    [source, connection, isOffered],
  );
}

/** The devices as they are now, once they are known. */
export function useDevices(port: DevicePort | undefined): DeviceList | undefined {
  const [seen, setSeen] = useState<{ port: DevicePort; outcome: Outcome<DeviceList> }>();
  useEffect(() => port?.watch((outcome) => setSeen({ port, outcome })), [port]);
  return port && seen?.port === port && seen.outcome.ok ? seen.outcome.value : undefined;
}
