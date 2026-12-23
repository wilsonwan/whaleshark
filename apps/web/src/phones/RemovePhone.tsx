import type { PairedPhone } from "@whaleshark/protocol";
import { useState } from "react";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import type { PhonesSource } from "./source";

export function RemovePhone({
  phone,
  name,
  source,
  onClose,
}: {
  phone: PairedPhone;
  name: string;
  source: PhonesSource;
  onClose: () => void;
}) {
  const [state, setState] = useState<"asking" | "removing" | "elsewhere">("asking");
  const [failure, setFailure] = useState<string>();
  const remove = async () => {
    setState("removing");
    const reply = await source.remove(phone.id);
    if (!reply.ok) {
      setFailure(reply.failure.message);
      setState("asking");
    } else if (reply.value.keyElsewhere) setState("elsewhere");
    else onClose();
  };
  if (state === "elsewhere")
    return (
      <Dialog
        open
        title={`${phone.name} was removed`}
        onOpenChange={onClose}
        footer={
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        }
      >
        <p>
          The same key is also on a line that you added to{" "}
          <code className="font-code text-code">~/.ssh/authorized_keys</code> on {name}. Remove that
          line too, or it can still connect.
        </p>
      </Dialog>
    );
  return (
    <Dialog
      open
      title={`Remove ${phone.name}?`}
      onOpenChange={onClose}
      description={`This takes its key away from ${name} and ends its open connections.`}
      footer={
        <>
          <DialogClose>
            <Button>Cancel</Button>
          </DialogClose>
          <Button variant="danger" disabled={state === "removing"} onClick={() => void remove()}>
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
