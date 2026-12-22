import { localMachine } from "../desktop/server";
import { unavailableLines } from "../dictation/display";
import {
  canDictate,
  speechMachine,
  useSpeechMachines,
  useSpeechStatuses,
  type SpeechMachine,
} from "../dictation/place";
import type { DictationStatus } from "../dictation/source";
import { computerOf, oncePerComputer } from "../machines";
import { ConnectionIcon } from "../machines/ConnectionIcon";
import { useSavedSetting, writeSavedSetting } from "../saved-settings/store";
import { useSource } from "../sessions/data";
import { RadioGroup } from "../ui/RadioGroup";
import { SettingsGroup } from "./SettingsGroup";

function stateLine(status: DictationStatus): string {
  if (status.status === "available") return status.engines ? "Connected" : "Needs a newer server";
  switch (status.reason) {
    case "not-connected":
      return "Not connected";
    case "no-dictation":
      return "No dictation. Update its server.";
    default:
      return unavailableLines[status.reason];
  }
}

/** The connections dictation can run on, the one it runs on, and the one whose settings the page shows. */
export function useSpeechPlace() {
  const reached = useSpeechMachines();
  const machines = oncePerComputer(reached, canDictate);
  const statuses = useSpeechStatuses(machines);
  const [chosen] = useSavedSetting("dictation.computer");
  const runsOn = speechMachine(chosen, reached);
  const scope = useSource().machineId ?? localMachine;
  const shown = reached.find((machine) => machine.id === (runsOn ?? scope)) ?? reached[0];
  return { machines, statuses, runsOn, shown };
}

/** Chooses the connection this app runs dictation on. */
export function SpeechMachineGroup({
  machines,
  statuses,
  runsOn,
}: {
  machines: readonly SpeechMachine[];
  statuses: readonly DictationStatus[];
  runsOn: string | null;
}) {
  return (
    <SettingsGroup
      title="Run dictation on"
      note={
        runsOn === null ? (
          <p className="px-1 text-small text-muted">
            Until you choose, each session uses its own connection.
          </p>
        ) : null
      }
    >
      <RadioGroup
        aria-label="Run dictation on"
        className="gap-0 py-0.5 [&>label]:w-full [&>label]:px-3.5 [&>label]:py-1.5"
        value={runsOn}
        onValueChange={(id) => {
          const machine = machines.find((row) => row.id === id);
          if (machine) writeSavedSetting("dictation.computer", computerOf(machine));
        }}
        options={machines.map((machine, index) => {
          const status = statuses[index]!;
          return {
            value: machine.id,
            disabled: status.status === "available" && !status.engines,
            label: (
              <span className="flex min-w-0 items-center gap-2">
                <ConnectionIcon machine={machine.id} className="size-4 shrink-0 stroke-[1.75]" />
                <span className="truncate font-medium">{machine.name}</span>
                {machine.local && <span className="text-muted">This computer</span>}
              </span>
            ),
            description: stateLine(status),
          };
        })}
      />
    </SettingsGroup>
  );
}
