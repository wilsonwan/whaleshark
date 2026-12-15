import { useConnection } from "../sessions/data";
import { cx } from "../ui/classes";
import { Revealed } from "../ui/Revealed";
import { useCleanupMachine } from "../worktrees/cleanup";

const sentence = "These settings are kept on this machine.";

/**
 * Says which machine the settings beside it change. `name` replaces the current machine's display
 * name, and `null` leaves the name out. `inset` fits it inside a settings group.
 */
export function MachineCaption({ name, inset }: { name?: string | null; inset?: boolean }) {
  const current = useCleanupMachine(useConnection());
  const shown = name === undefined ? current : name;
  return (
    <p className={cx("text-small text-muted", inset ? "px-3.5 pt-1.5" : "px-1")}>
      {shown ? (
        <>
          <Revealed text={shown} />: {sentence.toLowerCase()}
        </>
      ) : (
        sentence
      )}
    </p>
  );
}
