import { useState } from "react";
import { Cable } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import { Row } from "../ui/Row";

/** Opens how to connect a real phone. */
export function ConnectPhone({ computer }: { computer: string }) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Row
        className="min-h-13"
        icon={<Cable aria-hidden />}
        title="Connect a phone"
        onClick={() => setOpen(true)}
      />
      <Dialog title="Connect a phone" open={isOpen} onOpenChange={setOpen}>
        <h3 className="font-medium">With a cable</h3>
        <p className="text-muted">
          Plug it into {computer}, then say yes on the phone to “Allow USB debugging?”
        </p>
        <h3 className="mt-2 font-medium">The first time</h3>
        <p className="mb-2 text-muted">
          On the phone, open Settings, About phone, and tap “Build number” seven times. Then turn on
          “USB debugging” in Developer options.
        </p>
      </Dialog>
    </>
  );
}
