import { useCallback, useEffect, useState } from "react";
import type { DeviceSetup, DeviceToolsOffer } from "@whaleshark/protocol";
import type { Outcome } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Progress } from "../ui/Progress";
import type { DevicePort } from "./source";
import { inSize, timeLeft } from "./words";

function useOffer(port: DevicePort) {
  const [outcome, setOutcome] = useState<Outcome<DeviceToolsOffer>>();
  const [reads, setReads] = useState(0);
  useEffect(() => {
    let isOver = false;
    void port.offerTools().then((next) => {
      if (!isOver) setOutcome(next);
    });
    return () => {
      isOver = true;
    };
  }, [port, reads]);
  const readAgain = useCallback(() => {
    setOutcome(undefined);
    setReads((count) => count + 1);
  }, []);
  return { outcome, readAgain };
}

function Terms({
  terms,
  isOpen,
  setOpen,
  accept,
}: {
  terms: string;
  isOpen: boolean;
  setOpen: (isOpen: boolean) => void;
  accept: () => void;
}) {
  return (
    <Dialog
      title="Google’s terms for the Android tools"
      open={isOpen}
      onOpenChange={setOpen}
      footer={
        <>
          <DialogClose>
            <Button variant="quiet">Close</Button>
          </DialogClose>
          <Button variant="primary" onClick={accept}>
            Accept and install
          </Button>
        </>
      }
    >
      <p className="whitespace-pre-line text-muted select-text wrap-anywhere">{terms}</p>
    </Dialog>
  );
}

/** How far an installation is. */
export function ToolsProgress({
  port,
  progress: { received, total, secondsLeft, isUnpacking },
}: {
  port: DevicePort;
  progress: NonNullable<DeviceSetup["progress"]>;
}) {
  const [isEnding, setEnding] = useState(false);
  return (
    <div className="flex flex-col gap-2 px-2.5 py-3">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span role="status">Installing the Android tools</span>
        <span className="text-small text-muted">
          {isUnpacking
            ? "Unpacking"
            : [inSize(received, total), secondsLeft === undefined ? "" : timeLeft(secondsLeft)]
                .filter(Boolean)
                .join(", ")}
        </span>
        <Button
          variant="quiet"
          size="small"
          className="ml-auto"
          disabled={isEnding}
          onClick={() => {
            setEnding(true);
            void port.cancelTools().then(() => setEnding(false));
          }}
        >
          Cancel
        </Button>
      </div>
      <Progress
        aria-label="Installation of the Android tools"
        value={isUnpacking ? null : (received / total) * 100}
      />
    </div>
  );
}

/** Offers to install what the computer lacks, once the person accepts the terms of its maker. */
export function ToolsOffer({
  port,
  setup,
  computer,
}: {
  port: DevicePort;
  setup: DeviceSetup;
  computer: string;
}) {
  const { outcome, readAgain } = useOffer(port);
  const [isReading, setReading] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [refused, setRefused] = useState<string>();
  const offer = outcome?.ok ? outcome.value : undefined;
  const problem = outcome && !outcome.ok ? outcome.failure.message : (refused ?? setup.problem);
  const accept = async () => {
    if (!offer) return;
    setReading(false);
    setBusy(true);
    setRefused(undefined);
    const begun = await port.installTools(offer.offer);
    setBusy(false);
    if (begun.ok) return;
    setRefused(begun.failure.message);
    readAgain();
  };
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <p className="text-balance text-small text-muted">
        {setup.for === "emulators"
          ? `To run apps, ${computer} needs Google’s emulator.`
          : `To reach a phone, ${computer} needs Google’s program for that.`}{" "}
        {offer &&
          `This happens once: ${inSize(offer.download)} to download, about ${inSize(offer.disk)} on the disk.`}
      </p>
      {problem && (
        <p role="alert" className="text-small text-error">
          {problem}
        </p>
      )}
      {outcome && !outcome.ok ? (
        <Button onClick={readAgain}>Try again</Button>
      ) : (
        <Button variant="primary" disabled={!offer || isBusy} onClick={() => void accept()}>
          Accept and install
        </Button>
      )}
      {offer && (
        <>
          <Button variant="quiet" size="small" onClick={() => setReading(true)}>
            Read Google’s terms
          </Button>
          <Terms
            terms={offer.terms}
            isOpen={isReading}
            setOpen={setReading}
            accept={() => void accept()}
          />
        </>
      )}
    </div>
  );
}
