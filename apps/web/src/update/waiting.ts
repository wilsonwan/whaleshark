import type { MarkTone } from "../ui/Mark";
import { getUpdate, useUpdate } from "./current";
import type { UpdateState } from "./desktop";

export interface WaitingUpdate {
  tone: MarkTone;
  words: string;
}

function waiting(state: UpdateState | undefined): WaitingUpdate | undefined {
  if (!state?.version || state.dismissed) return undefined;
  if (state.kind === "available") return { tone: "accent", words: "update ready" };
  if (state.kind === "failed") return { tone: "error", words: "update failed" };
  return undefined;
}

/** The update that needs the person, or undefined while none does. */
export const useWaitingUpdate = () => waiting(useUpdate());

const announced = new Set<string>();

/** Whether an update waits that this has not said before, for as long as the page lives. */
export function announceUpdate() {
  const state = getUpdate();
  const update = waiting(state);
  if (!state || !update) return false;
  const key = `${state.version} ${update.words}`;
  if (announced.has(key)) return false;
  announced.add(key);
  return true;
}
