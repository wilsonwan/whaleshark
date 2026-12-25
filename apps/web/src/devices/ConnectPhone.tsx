import { useState } from "react";
import { Cable } from "lucide-react";
import { Dialog } from "../ui/Dialog";
import { Row } from "../ui/Row";
import { PairPhone } from "./PairPhone";
import type { DevicePort } from "./source";

/** Opens how to connect a real phone. */
export function ConnectPhone({
  port,
  computer,
  canPair,
}: {
  port: DevicePort;
  computer: string;
  /** Whether the server takes the code that a phone shows. */
  canPair: boolean;
}) {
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
        {canPair && (
          <>
            <h3 className="mt-2 font-medium">Over Wi-Fi</h3>
            <p className="text-muted">
              On the phone, open Settings, Developer options, and turn on “Wireless debugging”. Open
              it, choose “Pair device with pairing code” and type the code here.
            </p>
            <PairPhone port={port} done={() => setOpen(false)} />
          </>
        )}
        <h3 className="mt-2 font-medium">The first time</h3>
        <p className="mb-2 text-muted">
          On the phone, open Settings, About phone, and tap “Build number” seven times. Then turn on
          “USB debugging” in Developer options.
        </p>
      </Dialog>
    </>
  );
}
