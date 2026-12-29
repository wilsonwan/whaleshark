import { useRef, useState, useSyncExternalStore } from "react";
import type { MissionRow, Missions } from "../sessions";
import { IconPicker, type Look } from "./IconPicker";

/** Saves each choice at once and in order, and shows it meanwhile. */
function useLook(store: Missions, { id, data }: Pick<MissionRow, "id" | "data">) {
  const [chosen, setChosen] = useState<Partial<Look>>();
  const [failure, setFailure] = useState("");
  const next = useRef<Partial<Look>>(undefined);
  const saving = useRef(false);
  async function save() {
    saving.current = true;
    try {
      while (next.current) {
        const change = next.current;
        next.current = undefined;
        await store.call("missions.update", { id, ...change });
      }
    } catch (problem) {
      next.current = undefined;
      setFailure(problem instanceof Error ? problem.message : "That did not work.");
    }
    saving.current = false;
    setChosen(undefined);
  }
  function choose(change: Partial<Look>) {
    next.current = { ...next.current, ...change };
    setChosen((before) => ({ ...before, ...change }));
    setFailure("");
    if (!saving.current) void save();
  }
  return { icon: data.icon, color: data.color ?? "", ...chosen, failure, choose };
}

/** The icon and the colour of a project. Every choice is saved at once. */
export function LookFields({
  store,
  row,
}: {
  store: Missions;
  row: Pick<MissionRow, "id" | "data">;
}) {
  const { connection, hasLooks } = useSyncExternalStore(
    store.subscribe,
    store.snapshot,
    store.snapshot,
  );
  const { icon, color, failure, choose } = useLook(store, row);
  return (
    <IconPicker
      icon={icon}
      color={color}
      hasColours={hasLooks}
      disabled={connection === undefined}
      failure={failure}
      onChoose={choose}
    />
  );
}
