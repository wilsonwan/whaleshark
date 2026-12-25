import { createContext, useContext, useSyncExternalStore } from "react";
import type { HubComputers, HubPicture } from "./computers";
import type { LinkedComputers } from "./linked-computers";

const HubContext = createContext<HubComputers | undefined>(undefined);

export const HubProvider = HubContext.Provider;

/** Undefined without an app that is connected to computers. */
export const useHub = () => useContext(HubContext);

export const useHubPicture = (hub: HubComputers) =>
  useSyncExternalStore(hub.subscribe, hub.picture, hub.picture);

const noSubscription = () => () => {};
const nothing = () => undefined;

/** What this app knows of the hub, or nothing without connections to computers. */
export function useHubNow() {
  const hub = useHub();
  const picture = useSyncExternalStore<HubPicture | undefined>(
    hub?.subscribe ?? noSubscription,
    hub?.picture ?? nothing,
  );
  const chosen = useSyncExternalStore<ReturnType<HubComputers["choice"]["state"]> | undefined>(
    hub?.choice.subscribe ?? noSubscription,
    hub?.choice.state ?? nothing,
  );
  return hub && picture && chosen && { hub, picture, used: chosen.used };
}

export const useChosenHub = ({ choice }: HubComputers) =>
  useSyncExternalStore(choice.subscribe, choice.state, choice.state);

const LinkedContext = createContext<LinkedComputers | undefined>(undefined);

export const LinkedProvider = LinkedContext.Provider;

/** Undefined without an app that is connected to computers. */
export const useLinked = () => useContext(LinkedContext);

export const useLinkedPicture = (linked: LinkedComputers) =>
  useSyncExternalStore(linked.subscribe, linked.picture, linked.picture);
