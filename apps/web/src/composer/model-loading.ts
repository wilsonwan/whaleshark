import { useDictationOf, useDictationSource } from "../dictation";
import type { Bar } from "./dictate";

/** Whether the model that is to hear the dictation is still being loaded. */
export function useModelLoading(bar: Bar | undefined): boolean {
  const own = useDictationSource();
  const active = bar?.kind === "listening" ? bar : undefined;
  const status = useDictationOf(active?.source ?? own);
  const engine = active && status.status === "available" ? status.state.engine.state : undefined;
  return engine === "starting" || engine === "loading";
}
