import { useState } from "react";
import type { Device } from "@whaleshark/protocol";
import { TitleText, type Outcome } from "../sessions";
import { Button } from "../ui/Button";
import type { DevicePort } from "./source";
import type { DeviceUser } from "./use";

/** What the person does with one emulator, and what came of it. */
export interface EmulatorDoing {
  isAsking: boolean;
  isBusy: boolean;
  problem: string | undefined;
  start: () => void;
  /** Asks first when an agent uses it. */
  stop: () => void;
  cancel: () => void;
  keep: () => void;
}

export function useEmulator(
  port: DevicePort,
  { id, use }: Device,
  choose: (device: string) => void,
): EmulatorDoing {
  const [isAsking, setAsking] = useState(false);
  const [isBusy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string>();
  const wait = async <T,>(work: Promise<Outcome<T>>): Promise<T | undefined> => {
    setBusy(true);
    setAsking(false);
    setProblem(undefined);
    const outcome = await work;
    setBusy(false);
    if (outcome.ok) return outcome.value;
    setProblem(outcome.failure.message);
    return undefined;
  };
  return {
    isAsking: isAsking && use !== undefined,
    isBusy,
    problem,
    start: () => void wait(port.start(id)).then((started) => started && choose(started.device)),
    stop: () => (use && !isAsking ? setAsking(true) : void wait(port.stop(id))),
    cancel: () => void wait(port.stop(id)),
    keep: () => setAsking(false),
  };
}

export function StopQuestion({ user }: { user: DeviceUser }) {
  return (
    <span className="text-appr-badge-fg">
      {user.isOwn ? (
        "The agent"
      ) : user.title === undefined ? (
        "Another agent"
      ) : (
        <>
          “<TitleText title={user.title} />”
        </>
      )}{" "}
      is testing on it. Stop it?
    </span>
  );
}

export function EmulatorButtons({
  device,
  doing,
  canStart,
}: {
  device: Device;
  doing: EmulatorDoing;
  canStart: boolean;
}) {
  const { name, state, waitsFor, isStopping } = device;
  const { isBusy, isAsking } = doing;
  if (isStopping) return null;
  if (waitsFor)
    return (
      <Button size="small" aria-label={`Cancel ${name}`} disabled={isBusy} onClick={doing.cancel}>
        Cancel
      </Button>
    );
  if (state === "off")
    return (
      canStart && (
        <Button size="small" aria-label={`Start ${name}`} disabled={isBusy} onClick={doing.start}>
          Start
        </Button>
      )
    );
  return (
    <>
      {isAsking && (
        <Button size="small" variant="quiet" aria-label={`Keep ${name}`} onClick={doing.keep}>
          Keep
        </Button>
      )}
      <Button
        size="small"
        variant={isAsking ? "danger" : "default"}
        aria-label={`Stop ${name}`}
        disabled={isBusy}
        onClick={doing.stop}
      >
        Stop
      </Button>
    </>
  );
}
