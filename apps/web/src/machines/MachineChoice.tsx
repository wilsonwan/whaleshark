import { computerWarning } from "./computer-use";
import { Shuffle } from "lucide-react";
import { ConnectionNotice, directorySummary, machineSummary, type Summary } from "../connection";
import { ready, useSource, useSourceState } from "../sessions";
import { Button } from "../ui/Button";
import { Select, type SelectItem } from "../ui/SearchSelect";
import { ConnectionIcon } from "./ConnectionIcon";
import { useMachines, useMachinesStore } from "./context";

const icon = (id: string) => <ConnectionIcon machine={id} />;

function useMachineOptions(
  describe: (id: string, name: string, summary: Summary) => SelectItem<string>,
) {
  const saved = useMachines();
  const machines = useSourceState()?.machines ?? [];
  return saved.loaded
    ? saved.machines.map((row) => {
        const current = machines.find((machine) => machine.id === row.id);
        const summary = current ? directorySummary(current) : machineSummary(row);
        return describe(row.id, row.name, summary);
      })
    : machines.map((row) => describe(row.id, row.name, directorySummary(row)));
}

/** How to reach the chosen connection while it is not ready. Nothing while it is. */
export function MachineRecovery() {
  const store = useMachinesStore();
  const source = useSource();
  const machines = useSourceState()?.machines ?? [];
  const chosen = machines.find((row) => row.id === source.machineId);
  if (!source.forMachine || !chosen || (chosen.active && ready(chosen.connection))) return null;
  return (
    <>
      <p role="status" className="sr-only">
        {chosen.name} · {directorySummary(chosen).text}. Results may be out of date.
      </p>
      {!chosen.active ? (
        <Button onClick={() => store?.desktop.connect(chosen.id)}>Connect</Button>
      ) : store?.sample ? (
        <Button onClick={() => store.desktop.retry(chosen.id)}>Try again</Button>
      ) : (
        <ConnectionNotice hasData={false} />
      )}
    </>
  );
}

function chooseConnection(control: string, onChoose: (id: string) => void, id: string) {
  const trigger = document.getElementById(control);
  onChoose(id);
  requestAnimationFrame(() => {
    if (!trigger?.isConnected) document.getElementById(control)?.focus();
  });
}

/** The choice of the connection a page belongs to, or nothing while there is only that one. */
export function PageMachine({ onChoose }: { onChoose: (id: string) => void }) {
  const source = useSource();
  const options = useMachineOptions((id, name, summary) => ({
    value: id,
    label: summary.tone === "connected" ? name : `${name} · ${summary.text}`,
    icon: icon(id),
  }));
  const selected = options.find((option) => option.value === source.machineId);
  if (!source.forMachine || (selected && options.length === 1)) return null;
  return (
    <Select
      id="page-machine"
      aria-label="Applies to"
      className="text-muted! not-hover:not-data-popup-open:bg-transparent!"
      icon={<ConnectionIcon machine={selected?.value ?? null} />}
      value={selected?.value ?? null}
      placeholder="Choose a connection"
      items={options}
      onValueChange={(id) => chooseConnection("page-machine", onChoose, id)}
    />
  );
}

const automaticValue = "automatic";

export function MachineChoice({
  compact = false,
  disabled,
  automatic,
  onChoose,
}: {
  compact?: boolean;
  disabled?: boolean;
  /** Offers to leave the choice open, for the computer with the most room. */
  automatic?: { isOn: boolean; onChoose: () => void } | undefined;
  onChoose: (id: string) => void;
}) {
  const source = useSource();
  const machines = useSourceState()?.machines;
  const options = useMachineOptions((id, name, summary) =>
    compact
      ? { value: id, label: name, icon: icon(id), disabled: summary.tone !== "connected" }
      : { value: id, label: name, icon: icon(id), detail: summary.text },
  ).map((option) => ({
    ...option,
    warning: compact
      ? computerWarning(machines?.find((row) => row.id === option.value)?.connection)
      : undefined,
  }));
  const selected = options.find((option) => option.value === source.machineId);
  const control = compact ? "session-machine" : "project-machine";
  if (!source.forMachine) return null;
  return (
    <div className="flex flex-col gap-2">
      <Select
        id={control}
        aria-label="Connection"
        icon={
          compact &&
          (automatic?.isOn ? <Shuffle /> : <ConnectionIcon machine={selected?.value ?? null} />)
        }
        className={selected?.disabled && !automatic?.isOn ? "opacity-45" : undefined}
        value={automatic?.isOn ? automaticValue : (selected?.value ?? null)}
        placeholder="Choose a connection"
        disabled={disabled}
        items={
          automatic
            ? [{ value: automaticValue, label: "Automatic", icon: <Shuffle /> }, ...options]
            : options
        }
        onValueChange={(id) =>
          id === automaticValue ? automatic?.onChoose() : chooseConnection(control, onChoose, id)
        }
      />
      {!compact && <MachineRecovery />}
    </div>
  );
}
