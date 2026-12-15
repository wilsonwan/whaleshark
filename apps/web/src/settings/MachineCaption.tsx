import { Layers } from "lucide-react";
import { directorySummary } from "../connection/status";
import { ConnectionIcon } from "../machines/ConnectionIcon";
import { inSentence, useMachineName } from "../machines/name";
import { useSource } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { getOverlays, openSettings } from "../shell/overlays";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/SearchSelect";
import { chooseScope, useScope } from "./scope";
import { listNames } from "./setting";

const everyConnection = "";

/** Marks the control that chooses the connection, so that it can take focus again after a choice. */
export const scopeMark = "data-settings-scope";

/**
  A section's caption: the connections whose settings the section holds, and with several, the choice
  of them. With `own`, the section holds what belongs to one connection, so it does not offer all.
*/
export function MachineScope({ own = false }: { own?: boolean }) {
  const source = useSource();
  const name = useMachineName();
  const { machines, several, chosen } = useScope();
  if (!several)
    return (
      <>
        Applies to <Revealed text={inSentence(name ?? "the connection you choose")} />
      </>
    );
  const value = own ? (source.machineId ?? null) : (chosen ?? everyConnection);
  return (
    <span className="inline-flex min-w-0 items-center">
      <span className="shrink-0">Applies to</span>
      <Select
        {...{ [scopeMark]: "" }}
        aria-label="Applies to"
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
    </span>
  );
}

/** A section's caption for settings that the app keeps itself. */
export const appScope = "Applies to this app";

/** Names the connections that a change leaves as they are, while all are chosen. */
export function LeftOut() {
  const { machines, all } = useScope();
  const names = machines
    .filter((machine) => !ready(machine.connection))
    .map((machine) => inSentence(machine.name));
  if (!all || names.length === 0) return null;
  return (
    <p role="status" className="px-1 text-small text-muted wrap-anywhere">
      {listNames(names)}{" "}
      {names.length === 1
        ? "is not connected, so it keeps its settings."
        : "are not connected, so they keep their settings."}
    </p>
  );
}

/** The caption of a page whose settings all have one scope. */
export function MachineCaption({
  own = false,
  leftOut = !own,
}: {
  own?: boolean;
  /** Whether to name the connections that keep their settings. */
  leftOut?: boolean;
}) {
  const { several } = useScope();
  return (
    <div className="flex flex-col gap-1">
      <div className="px-1 text-small text-muted wrap-anywhere">
        <MachineScope own={own} />
        {!several && "."}
      </div>
      {leftOut && <LeftOut />}
    </div>
  );
}
