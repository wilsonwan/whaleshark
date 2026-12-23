import { useRef, useSyncExternalStore } from "react";
import { type InStep, ownSync } from "./sync";

export { createKept, type Kept, ownKept } from "./kept";
export { JoinedNotice } from "./JoinedNotice";
export { MetNotice } from "./MetNotice";
export { changedOnAnotherDevice, markSeen, seenBeside } from "./seen";
export {
  readSavedSetting,
  renameComputer,
  resetSavedSettings,
  storedSetting,
  useSavedSetting,
  watchSavedSettings,
  writeSavedSetting,
} from "./store";
export type { InStep } from "./sync";

export const followSettings = ownSync.follow;
export const leaveAllComputers = ownSync.reset;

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
