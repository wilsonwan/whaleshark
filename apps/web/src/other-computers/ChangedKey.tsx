import { useState, useSyncExternalStore } from "react";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { ConnectDialog } from "./ConnectDialog";
import { useOtherComputers } from "./context";
import type { OtherComputers } from "./source";
import { usePastStrayPress } from "./stray-press";

export function ChangedKey() {
  const others = useOtherComputers();
  return others ? <Question others={others} /> : null;
}

function Question({ others }: { others: OtherComputers }) {
  const computer = useSyncExternalStore(others.subscribe, others.changedKey);
  const [checking, setChecking] = useState<typeof computer>();
  if (!computer) return null;
  const close = () => others.dismissKey(computer.id);
  if (checking === computer) return <ConnectDialog computers={[computer]} onClose={close} />;
  return (
    <Ask
      key={computer.id}
      name={computer.name}
      onClose={close}
      onCheck={() => setChecking(computer)}
    />
  );
}

function Ask({
  name,
  onClose,
  onCheck,
}: {
  name: string;
  onClose: () => void;
  onCheck: () => void;
}) {
  const ready = usePastStrayPress();
  return (
    <Dialog
      open
      title="The host key has changed"
      onOpenChange={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button disabled={!ready} onClick={onCheck}>
            Check with another device
          </Button>
        </>
      }
    >
      <p className="wrap-anywhere">
        This app did not connect to {name}. Was it set up again? Check the number on another device
        before connecting.
      </p>
    </Dialog>
  );
}
