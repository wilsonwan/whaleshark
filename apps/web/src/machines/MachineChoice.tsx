import { ConnectionNotice } from "../connection/ConnectionNotice";
import { directorySummary, machineSummary, type Summary } from "../connection/status";
import { useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Button } from "../ui/Button";
import { Select } from "../ui/SearchSelect";
import { ConnectionIcon } from "./ConnectionIcon";
import { useMachines, useMachinesStore } from "./context";

const icon = (id: string) => <ConnectionIcon machine={id} />;

export function MachineChoice({
  compact = false,
  disabled,
  onChoose,
}: {
  compact?: boolean;
  disabled?: boolean;
  onChoose: (id: string) => void;
}) {
  const store = useMachinesStore();
  const source = useSource();
  const saved = useMachines();
  const machines = useSourceState()?.machines ?? [];
  const option = (id: string, name: string, summary: Summary) =>
    compact
      ? { value: id, label: name, icon: icon(id), disabled: summary.tone !== "connected" }
      : { value: id, label: name, icon: icon(id), detail: summary.text };
  const options = saved.loaded
    ? saved.machines.map((row) => {
        const current = machines.find((machine) => machine.id === row.id);
        const summary = current ? directorySummary(current) : machineSummary(row);
        return option(row.id, row.name, summary);
      })
    : machines.map((row) => option(row.id, row.name, directorySummary(row)));
  const selected = options.find((option) => option.value === source.machineId);
  const chosen = machines.find((row) => row.id === source.machineId);
  if (!source.forMachine) return null;
  return (
    <div className="flex flex-col gap-2">
      <Select
        aria-label="Connection"
        icon={compact && <ConnectionIcon machine={selected?.value ?? null} />}
        className={selected?.disabled ? "opacity-45" : undefined}
        value={selected?.value ?? null}
        placeholder="Choose a connection"
        disabled={disabled}
        items={options}
        onValueChange={onChoose}
      />
      {!compact && chosen && (!chosen.active || !ready(chosen.connection)) && (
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
      )}
    </div>
  );
}
