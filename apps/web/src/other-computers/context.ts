import { createContext, useContext, useSyncExternalStore } from "react";
import type { ListedComputer } from "@whaleshark/protocol";
import type { AccessCard } from "./answering";
import type { OtherComputers } from "./source";

const OtherComputersContext = createContext<OtherComputers | undefined>(undefined);

export const OtherComputersProvider = OtherComputersContext.Provider;

/** Undefined without an app that can connect to other computers. */
export const useOtherComputers = () => useContext(OtherComputersContext);

const never = () => () => {};
const noComputers: readonly ListedComputer[] = [];
const noCards: readonly AccessCard[] = [];

export function useListedComputers(): readonly ListedComputer[] {
  const others = useOtherComputers();
  const read = others?.others ?? (() => noComputers);
  return useSyncExternalStore(others?.subscribe ?? never, read, read);
}

export function useAccessCards(): readonly AccessCard[] {
  const answering = useOtherComputers()?.answering;
  const read = answering?.cards ?? (() => noCards);
  return useSyncExternalStore(answering?.subscribe ?? never, read, read);
}
