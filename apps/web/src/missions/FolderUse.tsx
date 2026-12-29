import { useRef } from "react";
import { inSentence, useMachineName } from "../machines";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

/** Says what it means to give a project a folder, before the first one is chosen. */
export function FolderUse({
  finalFocus,
  onCancel,
  onChoose,
}: {
  finalFocus: () => HTMLElement | boolean;
  onCancel: () => void;
  onChoose: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  const computer = inSentence(useMachineName() ?? "this computer");
  return (
    <Dialog
      open
      title="Let this project use a folder?"
      initialFocus={cancel}
      finalFocus={finalFocus}
      onOpenChange={(next) => !next && onCancel()}
      footer={
        <>
          <Button ref={cancel} variant="quiet" onClick={onCancel}>
            Cancel
          </Button>
          <Button variant="primary" onClick={onChoose}>
            Choose
          </Button>
        </>
      }
    >
      <ul className="flex list-disc flex-col gap-1.5 pl-5">
        <li>
          Threads may read and change files there and run commands, as far as the permissions of the
          project allow.
        </li>
        <li>
          They may do so on {computer} also while you are away and the app is closed, until you take
          the folder out of the project or archive the project.
        </li>
        <li>
          A folder is a place to work in, not a wall. What else an agent can reach depends on the
          agent and its permissions.
        </li>
      </ul>
    </Dialog>
  );
}
