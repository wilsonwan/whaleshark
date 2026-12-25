import { useCallback, useEffect, useState } from "react";
import {
  inSize,
  type DeviceSetup,
  type DeviceToolsOffer,
  type EmulatorSettings,
} from "@whaleshark/protocol";
import type { Outcome } from "../sessions";
import { Button } from "../ui/Button";
import { Dialog, DialogClose } from "../ui/Dialog";
import { Progress } from "../ui/Progress";
import type { DevicePort } from "./source";
import { timeLeft } from "./words";

function useOffer(port: DevicePort, version: string | undefined, isWanted: boolean) {
  const [answer, setAnswer] = useState<{
    version: string | undefined;
    outcome: Outcome<DeviceToolsOffer>;
  }>();
  const [reads, setReads] = useState(0);
  useEffect(() => {
    if (!isWanted) return;
    let isOver = false;
    void port.offerTools(version).then((outcome) => {
      if (!isOver) setAnswer({ version, outcome });
    });
    return () => {
      isOver = true;
    };
  }, [port, version, isWanted, reads]);
  const readAgain = useCallback(() => {
    setAnswer(undefined);
    setReads((count) => count + 1);
  }, []);
  return { outcome: answer?.version === version ? answer?.outcome : undefined, readAgain };
}

/** The offer of a version of Android, or of what the computer lacks, and the way to accept it. */
export function useInstallation(port: DevicePort, version?: string, isWanted = true) {
  const { outcome, readAgain } = useOffer(port, version, isWanted);
  const [isBusy, setBusy] = useState(false);
  const [refused, setRefused] = useState<{ version: string | undefined; message: string }>();
  const offer = outcome?.ok ? outcome.value : undefined;
  const failure = outcome && !outcome.ok ? outcome.failure.message : undefined;
  /** Says whether the installation has begun. */
  const accept = async (emulator?: EmulatorSettings): Promise<boolean> => {
    if (!offer) return false;
    setBusy(true);
    setRefused(undefined);
    const begun = await port.installTools(offer.offer, emulator);
    setBusy(false);
    if (begun.ok) return true;
    setRefused({ version, message: begun.failure.message });
    readAgain();
    return false;
  };
  return {
    offer,
    hasFailed: failure !== undefined,
    problem: failure ?? (refused?.version === version ? refused?.message : undefined),
    canAccept: offer !== undefined && !isBusy,
    isBusy,
    accept,
    readAgain,
  };
}

export const sizeWords = ({ download, disk }: DeviceToolsOffer) =>
  `This happens once: ${inSize(download)} to download, about ${inSize(disk)} on the disk.`;

/** Shows the terms of an offer, where they can be accepted too. */
export function ReadTerms({
  terms,
  canAccept,
  accept,
}: {
  terms: string;
  canAccept: boolean;
  accept: () => void;
}) {
  const [isOpen, setOpen] = useState(false);
  return (
    <>
      <Button variant="quiet" size="small" onClick={() => setOpen(true)}>
        Read Google’s terms
      </Button>
      <Dialog
        title="Google’s terms for the Android tools"
        open={isOpen}
        onOpenChange={setOpen}
        footer={
          <>
            <DialogClose>
              <Button variant="quiet">Close</Button>
            </DialogClose>
            <Button
              variant="primary"
              disabled={!canAccept}
              onClick={() => {
                setOpen(false);
                accept();
              }}
            >
              Accept and install
            </Button>
          </>
        }
      >
        <p className="whitespace-pre-line text-muted select-text wrap-anywhere">{terms}</p>
      </Dialog>
    </>
  );
}

/** How far an installation is. */
export function ToolsProgress({
  port,
  version,
  progress: { received, total, secondsLeft, isUnpacking },
}: {
  port: DevicePort;
  version: string | undefined;
  progress: NonNullable<DeviceSetup["progress"]>;
}) {
  const what = version ? `Android ${version}` : "the Android tools";
  const [isEnding, setEnding] = useState(false);
  return (
    <div className="flex flex-col gap-2 px-2.5 py-3">
      <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
        <span role="status">Installing {what}</span>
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
        aria-label={`Installation of ${what}`}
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
  const { offer, hasFailed, problem, canAccept, accept, readAgain } = useInstallation(port);
  const said = problem ?? setup.problem;
  return (
    <div className="flex flex-col items-center gap-3 text-center">
      <p className="text-balance text-small text-muted">
        {setup.for === "emulators"
          ? `To run apps, ${computer} needs Google’s emulator.`
          : `To reach a phone, ${computer} needs Google’s program for that.`}{" "}
        {offer && sizeWords(offer)}
      </p>
      {said && (
        <p role="alert" className="text-small text-error">
          {said}
        </p>
      )}
      {hasFailed ? (
        <Button onClick={readAgain}>Try again</Button>
      ) : (
        <Button variant="primary" disabled={!canAccept} onClick={() => void accept()}>
          Accept and install
        </Button>
      )}
      {offer && (
        <ReadTerms terms={offer.terms} canAccept={canAccept} accept={() => void accept()} />
      )}
    </div>
  );
}
