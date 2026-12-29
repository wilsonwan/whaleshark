import { Button } from "../../ui/Button";
import type { Draft } from "./drafts";

/** The text of another device beside the words of the person, who chooses one of the two. */
export function ChangedElsewhere({
  draft,
  text,
  canSave,
}: {
  draft: Draft;
  text: string;
  canSave: boolean;
}) {
  const back = () => draft.given()?.element()?.focus();
  return (
    <div className="flex min-w-0 flex-col gap-2 rounded-card bg-fill px-3 py-2.5 text-small">
      <p role="status">This changed on another device.</p>
      <div
        role="group"
        aria-label="The other text"
        tabIndex={0}
        className="max-h-40 overflow-y-auto whitespace-pre-wrap text-muted wrap-anywhere"
      >
        {text || "It is empty now."}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button
          size="small"
          onClick={() => {
            draft.discard();
            back();
          }}
        >
          Use the other text
        </Button>
        <Button
          size="small"
          disabled={!canSave}
          focusableWhenDisabled
          onClick={() => {
            back();
            void draft.saveOver();
          }}
        >
          Save mine
        </Button>
      </div>
    </div>
  );
}
