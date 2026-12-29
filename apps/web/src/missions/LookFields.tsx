import { Ban } from "lucide-react";
import { missionColors, missionLimits } from "@whaleshark/protocol";
import { useRef, useState, useSyncExternalStore } from "react";
import type { MissionRow, Missions } from "../sessions";
import { Button } from "../ui/Button";
import { cx, disabledLook } from "../ui/classes";
import { Input } from "../ui/Input";
import { Tooltip } from "../ui/Tooltip";
import { colourOf, inkOf } from "./looks";
import { Failure } from "./rows";

interface Look {
  icon: string;
  color: string;
}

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
  const disabled = connection === undefined;
  const current = colourOf(color);
  const hasAny = icon !== "" || (hasLooks && color !== "");
  const setIcon = (text: string) => {
    const next = text.trim();
    if (next !== icon && Array.from(next).length <= missionLimits.icon) choose({ icon: next });
  };
  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <Input
          aria-label="Icon"
          placeholder="🌱"
          className="w-12! text-center placeholder:opacity-40"
          disabled={disabled}
          value={icon}
          onChange={(event) => setIcon(event.target.value)}
        />
        <Button
          variant="quiet"
          size="small"
          disabled={disabled || !hasAny}
          focusableWhenDisabled
          onClick={() => choose({ icon: "", ...(hasLooks && { color: "" }) })}
        >
          Reset
        </Button>
      </div>
      {hasLooks && (
        <div role="group" aria-label="Colour" className="flex justify-between">
          {([undefined, ...missionColors] as const).map((colour) => {
            const name = colour ? colour[0]!.toUpperCase() + colour.slice(1) : "None";
            return (
              <Tooltip key={name} content={name}>
                <button
                  type="button"
                  aria-label={name}
                  aria-pressed={current === colour}
                  disabled={disabled}
                  onClick={() => choose({ color: colour ?? "" })}
                  className={cx(
                    "flex size-6 items-center justify-center rounded-full",
                    current === colour && "ring-2 ring-line-strong ring-inset",
                    disabledLook,
                  )}
                >
                  {colour ? (
                    <span
                      className="size-3.5 rounded-full"
                      style={{ backgroundColor: inkOf(colour) }}
                    />
                  ) : (
                    <Ban aria-hidden className="size-3.5 text-muted" />
                  )}
                </button>
              </Tooltip>
            );
          })}
        </div>
      )}
      <Failure>{failure}</Failure>
    </>
  );
}
