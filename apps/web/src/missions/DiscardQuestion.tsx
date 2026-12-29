import { useRef } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

/** Asks before a form with something in it closes. */
export function DiscardQuestion({
  finalFocus,
  onKeep,
  onDiscard,
}: {
  finalFocus: () => HTMLElement | boolean;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  const keep = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      title="Discard this project?"
      showClose={false}
      initialFocus={keep}
      finalFocus={finalFocus}
      onOpenChange={(next) => !next && onKeep()}
      footer={
        <>
          <Button ref={keep} variant="quiet" onClick={onKeep}>
            Keep editing
          </Button>
          <Button variant="danger" onClick={onDiscard}>
            Discard
          </Button>
        </>
      }
    >
      <p>It is not created yet. What you typed and chose in the form will be lost.</p>
    </Dialog>
  );
}
