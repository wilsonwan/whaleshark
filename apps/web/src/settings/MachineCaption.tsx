import { Layers } from "lucide-react";
import { directorySummary, TooOld } from "../connection";
import { ConnectionIcon, inSentence } from "../machines";
import { useSavedSetting } from "../saved-settings";
import { ready, useSource } from "../sessions";
import { getOverlays, openSettings } from "../shell/overlays";
import { Select } from "../ui/SearchSelect";
import { chooseScope, useScope } from "./scope";
import { listNames } from "./setting";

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

/**
  Names the connections that a change leaves as they are, while all are chosen, or offers the
  update of the chosen one when its server is too old.
*/
export function LeftOut() {
  const { machines, all, chosen } = useScope();
  const [sameEverywhere] = useSavedSetting("sameEverywhere");
  const names = machines
    .filter((machine) => !ready(machine.connection))
    .map(({ name }, index) => (index === 0 ? name : inSentence(name)));
  const shown = all ? undefined : (machines.find(({ id }) => id === chosen) ?? machines[0]);
  if (shown?.connection.source === "server" && shown.connection.tooOld)
    return (
      <TooOld machine={shown.id} className="pb-2 text-small text-muted">
        The server on {inSentence(shown.name)} is too old to change these settings here.
      </TooOld>
    );
  if (!all || names.length === 0) return null;
  return (
    <p role="status" className="pb-2 text-small text-muted wrap-anywhere">
      {listNames(names)}{" "}
      {names.length === 1
        ? "is not connected and keeps its settings."
        : "are not connected and keep their settings."}
      {sameEverywhere && " What your computers share follows at the next connection."}
    </p>
  );
}

/** A section's caption for settings that the app keeps itself. */
export const appScope = "Applies to this app";
