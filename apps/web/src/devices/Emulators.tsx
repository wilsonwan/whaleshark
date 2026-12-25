import { useId, useState } from "react";
import type { DeviceList, EmulatorProblem } from "@whaleshark/protocol";
import { CopyLine } from "../help";
import { SegmentedControl } from "../ui/SegmentedControl";
import type { DevicePort } from "./source";

type Emulators = NonNullable<DeviceList["emulators"]>;

const counts = (["1", "2", "3"] as const).map((value) => ({ value, label: value }));
const inGigabytes = (bytes: number) => Math.round(bytes / 1024 ** 3);
const atStart = (name: string) => name.charAt(0).toUpperCase() + name.slice(1);

/** Why the computer cannot run emulators, and what helps. */
export function EmulatorsProblem({
  problem,
  computer,
}: {
  problem: EmulatorProblem;
  computer: string;
}) {
  const isForNow = problem === "kvm-closed";
  return (
    <div role="status" className="flex flex-col gap-2 px-4 py-3">
      <p className="font-medium">
        {atStart(computer)} cannot run emulators{isForNow && " yet"}
      </p>
      {problem === "kvm-closed" && (
        <>
          <p className="text-small text-muted">
            Linux keeps them locked for your user. Unlock them once with this command. It asks for
            your password. Then restart {computer}.
          </p>
          <CopyLine text="sudo usermod -aG kvm $USER" />
        </>
      )}
      {problem === "kvm-missing" && (
        <p className="text-small text-muted">
          Its processor does not offer what they need. On a rented computer, the provider decides
          that. On your own, turn on virtualization in the settings that show before it starts.
        </p>
      )}
      {problem === "unsupported" && (
        <p className="text-small text-muted">There are none for this kind of computer.</p>
      )}
    </div>
  );
}

/** How many emulators may run at once. */
export function EmulatorLimit({
  port,
  emulators: { atOnce, memory, isSlow },
  computer,
}: {
  port: DevicePort;
  emulators: Emulators;
  computer: string;
}) {
  const label = useId();
  const [problem, setProblem] = useState<string>();
  const set = async (count: number) => {
    const outcome = await port.setAtOnce(count);
    setProblem(outcome.ok ? undefined : outcome.failure.message);
  };
  return (
    <div className="flex flex-col gap-1 px-4.5 py-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <span id={label} className="text-ui">
          Emulators at once
        </span>
        <SegmentedControl
          aria-labelledby={label}
          options={counts}
          value={String(atOnce) as "1" | "2" | "3"}
          onValueChange={(count) => void set(Number(count))}
        />
      </div>
      <p className="text-small text-muted">
        {atStart(computer)} has {inGigabytes(memory)} GB of memory. Each one needs 4 to 5 GB.
        {isSlow && " They are slow here, as there is no graphics card."}
      </p>
      {problem && (
        <p role="alert" className="text-small text-error">
          {problem}
        </p>
      )}
    </div>
  );
}
