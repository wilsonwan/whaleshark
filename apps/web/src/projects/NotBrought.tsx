import { useMachineName } from "../machines";
import { ready, useClones, useConnection, useSource } from "../sessions";
import { cx } from "../ui/classes";
import { isBroughtBy, useBringing } from "./bringing";
import { BringingState } from "./BringingState";

/** The projects that the source's computer did not get, apart from clones, which show themselves. */
export function NotBrought({ className }: { className?: string }) {
  const { machineId } = useSource();
  const name = useMachineName();
  const isReady = ready(useConnection());
  const { clones, dismissed } = useClones();
  const failed = clones.filter(({ state, id }) => state === "failed" && !dismissed.has(id));
  return useBringing()
    .filter(
      (entry) =>
        entry.machine === machineId &&
        entry.failure &&
        !failed.some((job) => isBroughtBy(entry, job)),
    )
    .map((entry) => (
      <section
        key={entry.key}
        aria-label={`${entry.name} on ${name}`}
        className={cx("flex flex-col gap-2 rounded-card bg-fill p-3 text-small", className)}
      >
        <p className="font-medium wrap-anywhere">
          {entry.name} <span className="font-normal text-muted">on {name}</span>
        </p>
        <BringingState entry={entry} isReady={isReady} />
      </section>
    ));
}
