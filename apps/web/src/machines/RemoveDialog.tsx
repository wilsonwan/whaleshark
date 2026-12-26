import { useState } from "react";
import { unsentMessageCount } from "../composer";
import { unsentAnswerCount } from "../requests";
import { useSource } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { useMachinesStore } from "./context";
import type { MachineSummary } from "./interface";

export function RemoveDialog({
  machine,
  onClose,
}: {
  machine: MachineSummary;
  onClose: () => void;
}) {
  const store = useMachinesStore();
  const [failure, setFailure] = useState<string | null>(null);
  const [removing, setRemoving] = useState(false);
  const count = unsentMessageCount(machine.id) + unsentAnswerCount(useSource(), machine.id);
  const warning = count
    ? ` This deletes ${count} unsent message${count === 1 ? "" : "s"} on this device.`
    : "";
  const remove = async () => {
    if (!store || removing) return;
    setRemoving(true);
    const result = await store.desktop.remove(machine.id);
    setRemoving(false);
    if (result.ok) onClose();
    else setFailure(result.message);
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={`Remove ${machine.name}?`}
      description={`This ends the link and deletes the saved connection.${warning} Nothing changes on ${machine.name}.`}
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="primary" disabled={removing} onClick={() => void remove()}>
            Remove
          </Button>
        </>
      }
    >
      {failure ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      ) : null}
    </Dialog>
  );
}
