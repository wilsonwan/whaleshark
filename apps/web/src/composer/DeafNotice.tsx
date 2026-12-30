import type { Model } from "../sessions";
import { useSavedSetting } from "../saved-settings";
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
  const [enabled] = useSavedSetting("dictation.enabled");
  return (
    <div role="status" className="box-row flex items-center gap-2">
      <span className="flex-1 wrap-anywhere">
        {model ? model.name : "The chosen model"} cannot hear recordings.
      </span>
      {enabled && (
        <Button disabled={busy} onClick={turn}>
          Turn into text
        </Button>
      )}
    </div>
  );
}
