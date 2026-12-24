import { UpdateHere } from "../connection";
import { type UnavailableReason, unavailableLines } from "../dictation";

/** Why a computer cannot dictate, with the update of its server where that is why. */
export function UnavailableDictation({
  reason,
  machine,
}: {
  reason: UnavailableReason;
  machine?: string;
}) {
  return (
    <div className="flex flex-col items-start gap-2 text-muted">
      <p role="status">{unavailableLines[reason]}</p>
      {reason === "no-dictation" && <UpdateHere machine={machine} />}
    </div>
  );
}
