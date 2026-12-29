import type { Mission, Params } from "@whaleshark/protocol";
import { useRef, useState } from "react";
import { MissionError } from "../../sessions";
import type { Project } from "../acts";
import { useSettings } from "./context";
import type { SaveOutcome } from "./drafts";

type Changes = Omit<Params<"missions.update">, "id" | "ifUnchanged">;
type Before = NonNullable<Params<"missions.update">["ifUnchanged"]>;

export const wordsOf = (problem: unknown) =>
  problem instanceof Error ? problem.message : "That did not work.";

export const isConflict = (problem: unknown) =>
  problem instanceof MissionError && problem.code === "conflict";

/** Changes the project, unless what it had before is not there any more. */
export async function saveMission(
  { store, id }: Pick<Project, "store" | "id">,
  changes: Changes,
  ifUnchanged?: Before,
): Promise<SaveOutcome> {
  try {
    await store.call("missions.update", { id, ...changes, ...(ifUnchanged && { ifUnchanged }) });
    return undefined;
  } catch (problem) {
    return isConflict(problem) ? "stale" : { failure: wordsOf(problem) };
  }
}

export const failureOf = (outcome: SaveOutcome) =>
  outcome === "stale" ? "This changed on another device." : (outcome?.failure ?? "");

/**
 * Shows a chosen value before it is saved. Choices in quick succession are saved one after another,
 * and only the last of those that wait. If one fails, the value of the server comes back.
 */
export function useChoice<Value>(
  value: Value,
  save: (value: Value, before: Value) => Promise<SaveOutcome>,
  onSaved?: (value: Value) => void,
) {
  const [early, setEarly] = useState<{ value: Value }>();
  const [failure, setFailure] = useState("");
  const next = useRef<{ value: Value }>(undefined);
  const isSaving = useRef(false);

  async function run(from: Value) {
    isSaving.current = true;
    let before = from;
    let outcome: SaveOutcome;
    while (next.current && !outcome) {
      const { value: chosen } = next.current;
      next.current = undefined;
      outcome = await save(chosen, before);
      if (!outcome) before = chosen;
    }
    next.current = undefined;
    isSaving.current = false;
    setEarly(undefined);
    setFailure(failureOf(outcome));
    if (!outcome) onSaved?.(before);
  }

  const choose = (chosen: Value) => {
    next.current = { value: chosen };
    setEarly({ value: chosen });
    setFailure("");
    if (!isSaving.current) void run(value);
  };
  return { value: early ? early.value : value, failure, isSaving: early !== undefined, choose };
}

type Field = "maxSessions" | "endless" | "continueAfterLimit" | "projectMessages" | "worker";

/** A field of the project that is saved as soon as it is chosen. */
export function useField<Key extends Field>(key: Key, onSaved?: (value: Mission[Key]) => void) {
  const { project, detail } = useSettings();
  return useChoice<Mission[Key]>(
    detail.mission[key],
    (value, before) => saveMission(project, { [key]: value }, { [key]: before }),
    onSaved,
  );
}
