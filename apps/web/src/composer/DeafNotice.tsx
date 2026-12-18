import type { Model } from "../sessions/data";
import { Button } from "../ui/Button";

/** Says that the chosen model cannot hear the attached recording, and offers to make it text. */
export function DeafNotice({
  model,
  busy,
  turn,
}: {
  model: Model | undefined;
  busy: boolean;
  turn: () => void;
}) {
  return (
    <div
      role="status"
      className="flex items-center gap-2 rounded-md border border-line bg-elevated px-3 py-1.5 text-small"
    >
      <span className="flex-1 wrap-anywhere">
        {model ? model.name : "The chosen model"} cannot hear recordings.
      </span>
      <Button disabled={busy} onClick={turn}>
        Turn into text
      </Button>
    </div>
  );
}
