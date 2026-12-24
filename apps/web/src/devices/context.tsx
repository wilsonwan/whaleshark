import { createContext, useContext, type ReactNode } from "react";
import type { DeviceSource } from "./source";

const Context = createContext<DeviceSource | undefined>(undefined);

export function DeviceProvider({
  source,
  children,
}: {
  source: DeviceSource | undefined;
  children: ReactNode;
}) {
  return <Context.Provider value={source}>{children}</Context.Provider>;
}

export const useDeviceSource = () => useContext(Context);
