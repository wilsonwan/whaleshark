import { useRef, useState } from "react";
import { type Setting, useSetting } from "../settings";

/**
 * A setting of the source's server as the person sees their choice: at once, while it is still
 * being saved. A choice made meanwhile is saved after it.
 */
export function useChoice<Value>(setting: Setting<Value>) {
  const state = useSetting(setting, true);
  const [wanted, setWanted] = useState<{ value: Value } | null>(null);
  const next = useRef<{ value: Value } | null>(null);
  const saving = useRef(false);
  async function choose(value: Value) {
    next.current = { value };
    setWanted({ value });
    if (saving.current) return;
    saving.current = true;
    while (next.current) {
      const { value: sent } = next.current;
      next.current = null;
      await state.write(sent);
    }
    saving.current = false;
    setWanted(null);
  }
  return {
    value: wanted ? wanted.value : state.value,
    known: state.known,
    saving: wanted !== null || state.saving,
    failed: state.failure !== null,
    keep: state.failure !== null && !state.awaitingConfirmation ? () => state.forget() : null,
    locked: state.targets.length === 0,
    problem: state.failure ?? state.lines[0] ?? null,
    choose: (value: Value) => void choose(value),
  };
}
