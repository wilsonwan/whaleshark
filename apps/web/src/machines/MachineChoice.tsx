import { ConnectionNotice } from "../connection/ConnectionNotice";
import { directorySummary, machineSummary } from "../connection/status";
import { useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { useMachines, useMachinesStore } from "./context";

export function MachineChoice({
  disabled,
  onChoose,
  icon,
}: {
  disabled?: boolean;
  onChoose: (id: string) => void;
  icon?: React.ReactNode;
}) {
  const store = useMachinesStore();
  const source = useSource();
  const saved = useMachines();
  const machines = useSourceState()?.machines ?? [];
  const options = saved.loaded
    ? saved.machines.map((row) => {
        const current = machines.find((machine) => machine.id === row.id);
        const summary = current ? directorySummary(current) : machineSummary(row);
        return { value: row.id, label: row.name + " · " + summary.text };
      })
    : machines.map((row) => ({
        value: row.id,
        label: row.name + " · " + directorySummary(row).text,
      }));
  const chosen = machines.find((row) => row.id === source.machineId);
  if (!source.forMachine) return null;
  return (
    <div className="flex flex-col gap-2">
      <Select
        aria-label="Machine"
        icon={icon}
        value={options.find((option) => option.value === source.machineId)?.value ?? null}
        placeholder="Choose a machine"
        disabled={disabled}
        items={options}
        onValueChange={onChoose}
      />
      {chosen && (!chosen.active || !ready(chosen.connection)) && (
        <>
          <p role="status" className="text-small text-muted">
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
