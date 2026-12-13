import { ConnectionNotice } from "../connection/ConnectionNotice";
import { directorySummary } from "../connection/status";
import { useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import { Button } from "../ui/Button";
import { Select } from "../ui/Select";
import { useMachinesStore } from "./context";

export function MachineChoice({
  disabled,
  onChoose,
}: {
  disabled?: boolean;
  onChoose: (id: string) => void;
}) {
  const store = useMachinesStore();
  const source = useSource();
  const machines = useSourceState()?.machines ?? [];
  const chosen = machines.find((row) => row.id === source.machineId);
  if (!source.forMachine) return null;
  return (
    <div className="flex flex-col gap-2">
      <Select
        aria-label="Machine"
        value={chosen?.id ?? null}
        placeholder="Choose a machine"
        disabled={disabled}
        items={machines.map((row) => ({
          value: row.id,
          label: row.name + " · " + directorySummary(row).text,
        }))}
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
