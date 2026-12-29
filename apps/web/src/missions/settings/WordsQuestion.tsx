import { useRef } from "react";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { type Draft, problemOf } from "./drafts";

/** Asks what becomes of words that are not saved. Save is only there when all of them can be. */
export function WordsQuestion({
  drafts,
  onKeep,
  onDiscard,
  onSave,
}: {
  drafts: readonly Draft[];
  onKeep: () => void;
  onDiscard: () => void;
  onSave: () => void;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  const [first] = drafts;
  const problems = drafts.flatMap((draft) => {
    const problem = problemOf(draft);
    return problem === undefined ? [] : [{ label: draft.label, problem }];
  });
  return (
    <Dialog
      open
      title="Save what you wrote?"
      initialFocus={keep}
      finalFocus={() => first?.given()?.element() ?? true}
      onOpenChange={(open) => !open && onKeep()}
      footer={
        <>
          <Button ref={keep} variant="quiet" onClick={onKeep}>
            Keep editing
          </Button>
          <Button onClick={onDiscard}>Discard</Button>
          {!problems.length && (
            <Button variant="primary" onClick={onSave}>
              Save
            </Button>
          )}
        </>
      }
    >
      {problems.length ? (
        <ul className="flex flex-col gap-1.5">
          {problems.map(({ label, problem }) => (
            <li key={label} className="wrap-anywhere">
              {`${label} cannot be saved: ${problem}`}
            </li>
          ))}
        </ul>
      ) : (
        <p>{`What you wrote in ${first?.label ?? "it"} is not saved yet.`}</p>
      )}
    </Dialog>
  );
}
