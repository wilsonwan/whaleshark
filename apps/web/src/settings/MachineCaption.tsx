import { inSentence, useMachineName } from "../machines/name";
import { Revealed } from "../ui/Revealed";

/** A section's caption: the connection whose settings the section holds. */
export function MachineScope() {
  const machine = useMachineName();
  return (
    <>
      Applies to <Revealed text={inSentence(machine ?? "the connection you choose")} />
    </>
  );
}

/** A section's caption for settings that the app keeps itself. */
export const appScope = "Applies to this app";

/** The caption of a page whose settings are all one machine's. */
export function MachineCaption() {
  return (
    <p className="px-1 text-small text-muted wrap-anywhere">
      <MachineScope />.
    </p>
  );
}
