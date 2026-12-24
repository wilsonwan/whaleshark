import { useId } from "react";
import { useSource } from "../sessions";
import { Checkbox } from "../ui/Checkbox";
import { useAlsoOn } from "./also-on";
import { type Computer, useComputers } from "./computers";

/** The computers beside the one a project is added on. */
export function useOtherComputers(): readonly Computer[] {
  const { machineId } = useSource();
  return useComputers().filter(({ id }) => id !== machineId);
}

/** Asks which other computers get a repository too. Nothing while there is no other. */
export function AlsoOn({ disabled }: { disabled?: boolean }) {
  const others = useOtherComputers();
  const { isOn, choose } = useAlsoOn(others);
  const id = useId();
  if (!others.length) return null;
  return (
    <div role="group" aria-labelledby={id} className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span id={id} className="text-small font-medium">
        Repositories also on
      </span>
      {others.map((computer) => (
        <Checkbox
          key={computer.id}
          label={computer.name}
          description={computer.isReady ? undefined : "when it is back"}
          checked={isOn(computer)}
          disabled={disabled}
          onCheckedChange={(on) => choose(computer.id, on)}
        />
      ))}
    </div>
  );
}
