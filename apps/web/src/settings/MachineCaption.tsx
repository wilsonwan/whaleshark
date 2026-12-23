import { Layers } from "lucide-react";
import { directorySummary } from "../connection";
import { ConnectionIcon } from "../machines/ConnectionIcon";
import { useSource } from "../sessions";
import { getOverlays, openSettings } from "../shell/overlays";
import { Select } from "../ui/SearchSelect";
import { chooseScope, useScope } from "./scope";

const everyConnection = "";

/**
  With several connections, the choice of whose settings a page holds. With `own`, the page holds
  what belongs to one connection, so it does not offer all.
*/
export function MachineScope({ own }: { own: boolean }) {
  const source = useSource();
  const { machines, several, chosen } = useScope();
  if (!several) return null;
  const value = own ? (source.machineId ?? null) : (chosen ?? everyConnection);
  return (
    <div className="ml-auto max-w-60 shrink-0">
      <Select
        aria-label="Applies to"
        className="bg-transparent!"
        icon={value ? <ConnectionIcon machine={value} /> : <Layers />}
        value={value}
        placeholder="Choose a connection"
        items={[
          ...(own ? [] : [{ value: everyConnection, label: "All connections", icon: <Layers /> }]),
          ...machines.map((machine) => {
            const summary = directorySummary(machine);
            return {
              value: machine.id,
              label:
                summary.tone === "connected" ? machine.name : `${machine.name} · ${summary.text}`,
              icon: <ConnectionIcon machine={machine.id} />,
            };
          }),
        ]}
        onValueChange={(next) => {
          chooseScope(next === everyConnection ? null : next);
          if (getOverlays().wordList) openSettings("word-list");
        }}
      />
    </div>
  );
}

/** A section's caption for settings that the app keeps itself. */
export const appScope = "Applies to this app";
