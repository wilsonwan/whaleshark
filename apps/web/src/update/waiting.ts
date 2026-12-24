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
export const waitingUpdate = () => waiting(getUpdate());
export const useWaitingUpdate = () => waiting(useUpdate());
