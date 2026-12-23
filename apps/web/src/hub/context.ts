import { createContext, useContext, useSyncExternalStore } from "react";
import type { HubComputers } from "./computers";

const HubContext = createContext<HubComputers | undefined>(undefined);

export const HubProvider = HubContext.Provider;

/** Undefined without an app that is connected to computers. */
export const useHub = () => useContext(HubContext);

export const useHubPicture = (hub: HubComputers) =>
  useSyncExternalStore(hub.subscribe, hub.picture, hub.picture);

export const useChosenHub = ({ choice }: HubComputers) =>
  useSyncExternalStore(choice.subscribe, choice.state, choice.state);
