import { useRef, useSyncExternalStore } from "react";
import { type InStep, ownSync } from "./sync";

export { createKept, type Kept, ownKept, sameValue } from "./kept";
export { JoinedNotice } from "./JoinedNotice";
export { UnsavedNotice } from "./UnsavedNotice";
export { MetNotice } from "./MetNotice";
export { chosenOn, changedOnAnotherDevice, markSeen, seenBeside } from "./seen";
export {
  correctSavedSetting,
  legacyKeys,
  readBindings,
  useBindings,
  writeBindings,
  type Bindings,
  readSavedSetting,
  renameComputer,
  resetSavedSettings,
  storedSetting,
  useSavedSetting,
  watchSavedSettings,
  writeSavedSetting,
} from "./store";
export type { InStep } from "./sync";

export const retryHub = ownSync.retryHub;
export const followSettings = ownSync.follow;
export const leaveAllComputers = ownSync.reset;

/** Whether a computer has every setting as it is here, apart from those it has no room for. */
export const inStepWith = {
  isSame: (computer: string) => ["in-step", "refused"].includes(ownSync.inStep(computer).state),
  subscribe: ownSync.subscribe,
};

/** How far the settings here and on the computer at a connection are the same. */
export function useInStep(computer: string): InStep {
  const held = useRef<InStep>(undefined);
  const read = () => {
    const next = ownSync.inStep(computer);
    if (JSON.stringify(next) !== JSON.stringify(held.current)) held.current = next;
    return held.current!;
  };
  return useSyncExternalStore(ownSync.subscribe, read, read);
}
