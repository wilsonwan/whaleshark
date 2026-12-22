import { ConnectionNotice } from "../connection/ConnectionNotice";
import { directorySummary, machineSummary, type Summary } from "../connection/status";
import { useSource, useSourceState } from "../sessions/data";
import { ready } from "../sessions/merged-source";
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
    <span className="inline-flex max-w-full min-w-0 items-center gap-1.5 text-small text-muted">
      <span className="shrink-0">Applies to</span>
      <Select
        aria-label="Applies to"
        className="not-hover:not-data-popup-open:bg-transparent!"
        icon={<ConnectionIcon machine={selected?.value ?? null} />}
        value={selected?.value ?? null}
        placeholder="Choose a connection"
        items={options}
        onValueChange={onChoose}
      />
    </span>
  );
}

export function MachineChoice({
  compact = false,
  disabled,
  onChoose,
}: {
  compact?: boolean;
  disabled?: boolean;
  onChoose: (id: string) => void;
}) {
  const source = useSource();
  const options = useMachineOptions((id, name, summary) =>
    compact
      ? { value: id, label: name, icon: icon(id), disabled: summary.tone !== "connected" }
      : { value: id, label: name, icon: icon(id), detail: summary.text },
  );
  const selected = options.find((option) => option.value === source.machineId);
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
      {!compact && <MachineRecovery />}
    </div>
  );
}
