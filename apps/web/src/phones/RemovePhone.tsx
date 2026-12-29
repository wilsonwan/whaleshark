import type { PairedPhone } from "@whaleshark/protocol";
import { useState } from "react";
import { inSentence } from "../machines";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import type { PhonesSource } from "./source";

export function RemovePhone({
  phone,
  name,
  alsoByHand,
  source,
  onClose,
}: {
  phone: PairedPhone;
  name: string;
  alsoByHand: boolean;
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
    } else if (reply.value.keyElsewhere || alsoByHand) setState("elsewhere");
    else onClose();
  };
  if (state === "elsewhere")
    return (
      <Dialog
        open
        title={`Removed the pairing for ${phone.name}`}
        onOpenChange={onClose}
        footer={
          <Button variant="primary" onClick={onClose}>
            Close
          </Button>
        }
      >
        <p>
          Access added by hand may remain on {inSentence(name)}. Check for this key in{" "}
          <code className="font-code text-code">~/.ssh/authorized_keys</code>. Remove that line too,
          or it can still connect.
        </p>
      </Dialog>
    );
  return (
    <Dialog
      open
      title={`Remove ${phone.name}?`}
      onOpenChange={() => {
        if (state !== "removing") onClose();
      }}
      showClose={state !== "removing"}
      description={`This removes the pairing on ${inSentence(name)} and ends connections using it. Other ways to connect may remain.`}
      footer={
        <>
          <DialogClose>
            <Button disabled={state === "removing"}>Cancel</Button>
          </DialogClose>
          <Button variant="danger" disabled={state === "removing"} onClick={() => void remove()}>
            Remove
          </Button>
        </>
      }
    >
      {alsoByHand ? <p>Access added by hand is managed separately.</p> : null}
      {failure ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      ) : null}
    </Dialog>
  );
}
