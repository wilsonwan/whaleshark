import { useRef } from "react";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";

const threads = (count: number) => `${count} ${count === 1 ? "thread" : "threads"}`;

/** Asks whether the open threads get the new model too. Closing it leaves them as they are. */
export function ThreadsQuestion({
  count,
  ofOtherAgents,
  finalFocus,
  onChange,
  onClose,
}: {
  count: number;
  /** How many stay as they are because they work with another agent. */
  ofOtherAgents: number;
  finalFocus: () => HTMLElement | true;
  onChange: () => void;
  onClose: () => void;
}) {
  const only = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      title="Change the open threads too?"
      initialFocus={only}
      finalFocus={finalFocus}
      onOpenChange={(open) => !open && onClose()}
      footer={
        <>
          <Button ref={only} onClick={onClose}>
            Only new threads
          </Button>
          <Button
            variant="primary"
            onClick={() => {
              onChange();
              onClose();
            }}
          >
            {`Change ${threads(count)}`}
          </Button>
        </>
      }
    >
      <p>
        {`${threads(count)} ${count === 1 ? "works" : "work"} with another model or level now.`} The
        first answer on a new model uses more of your plan, because it reads the whole conversation
        again.
      </p>
      {ofOtherAgents > 0 && (
        <p className="text-muted">
          {`${threads(ofOtherAgents)} ${ofOtherAgents === 1 ? "stays as it is, because it works" : "stay as they are, because they work"} with another agent.`}
        </p>
      )}
    </Dialog>
  );
}
