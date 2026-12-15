import { useMachineInSentence } from "../machines/useMachineInSentence";
import { Revealed } from "../ui/Revealed";

/** A section's caption: the machine whose settings the section holds. */
export function MachineScope() {
  const machine = useMachineInSentence();
  return (
    <>
      Applies to <Revealed text={machine ?? "the machine you connect to"} />
    </>
  );
}

/** A section's caption for settings that the app keeps itself. */
export const appScope = "Applies to this app, on every machine";

/** The caption of a page whose settings are all one machine's. */
export function MachineCaption() {
  return (
    <p className="px-1 text-small text-muted wrap-anywhere">
      <MachineScope />.
    </p>
  );
}
