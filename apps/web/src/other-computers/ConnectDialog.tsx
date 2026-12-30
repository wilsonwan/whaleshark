import type { ListedComputer } from "@whaleshark/protocol";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { GuideLink } from "../help";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { AccessNumber, grouped } from "./AccessNumber";
import type { Connecting, ConnectState } from "./asking";
import { useOtherComputers } from "./context";
import { usePastStrayPress } from "./stray-press";
import { namesText, notSameText, problemText } from "./words";

type Ending = Extract<ConnectState, { step: "ended" }>["end"];

const endings: Record<Exclude<Ending, "connected" | "problems" | "not-same">, string> = {
  refused: "The other device did not let this one in.",
  expired: "Nobody answered. A request ends after five minutes.",
  lost: "The request could not be passed on. Ask again in a moment.",
  "not-connected":
    "This device is not connected to a computer that can pass the request on. Connect to one of your computers first.",
  "old-servers":
    "The computers this device is connected to have an older Whaleshark, which cannot ask for you. Update one of them first.",
  "no-key": "This device could not make a key of its own to ask with.",
};

/** Connects to computers of the list, and asks for access where this device has none. */
export function ConnectDialog({
  computers,
  savedMachine,
  onPassword,
  onClose,
}: {
  computers: readonly ListedComputer[];
  savedMachine?: string;
  /** The person wants to sign in by hand to the one computer. */
  onPassword?: ((computer: ListedComputer) => void) | undefined;
  onClose: () => void;
}) {
  const others = useOtherComputers();
  const [connecting, setConnecting] = useState<Connecting>();
  const [attempt, setAttempt] = useState({ computers, savedMachine });
  useEffect(() => {
    const made = others?.connect(attempt.computers, attempt.savedMachine);
    setConnecting(made);
    const close = () => made?.close();
    window.addEventListener("pagehide", close);
    return () => {
      window.removeEventListener("pagehide", close);
      close();
    };
  }, [others, attempt]);
  if (!connecting) return null;
  return (
    <Steps
      connecting={connecting}
      computers={attempt.computers}
      onAgain={(left) => {
        setConnecting(undefined);
        setAttempt({ ...attempt, computers: left });
      }}
      onPassword={onPassword}
      onClose={onClose}
    />
  );
}

function Steps({
  connecting,
  computers,
  onAgain,
  onPassword,
  onClose,
}: {
  connecting: Connecting;
  computers: readonly ListedComputer[];
  onAgain: (computers: readonly ListedComputer[]) => void;
  onPassword?: ((computer: ListedComputer) => void) | undefined;
  onClose: () => void;
}) {
  const state = useSyncExternalStore(connecting.subscribe, connecting.state);
  const hasAsked = useRef(false);
  if (state.step === "asking") hasAsked.current = true;
  const isDone = state.step === "ended" && state.end === "connected";
  useEffect(() => {
    if (isDone) onClose();
  }, [isDone, onClose]);
  const only = computers.length === 1 ? computers[0] : undefined;
  if (isDone) return null;
  const isOther = state.problems.some(({ problem }) => problem === "other-key");
  const canUsePassword =
    onPassword && only && !isOther && (state.step === "asking" || state.step === "ended");
  return (
    <Dialog
      open
      title={only ? `Connect to ${only.name}` : "Connect to your other computers"}
      onOpenChange={onClose}
      footer={
        <>
          {canUsePassword ? (
            <Button onClick={() => onPassword(only)}>Use the password instead</Button>
          ) : null}
          {state.step === "ended" ? (
            <>
              <Button onClick={onClose}>Close</Button>
              <Button variant="primary" onClick={() => onAgain(connecting.remaining())}>
                {hasAsked.current ? "Ask again" : "Try again"}
              </Button>
            </>
          ) : state.step === "comparing" ? (
            <SameNumber key="same" onAnswer={connecting.compared} />
          ) : (
            <Button
              key="cancel"
              className={state.step === "connecting" ? "mr-auto" : ""}
              onClick={onClose}
            >
              Cancel
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3 wrap-anywhere">
        <Step state={state} />
        {state.problems.length ? (
          <ul role="alert" className="flex flex-col gap-1 text-error">
            {state.problems.map((problem) => (
              <li key={problem.name}>{problemText(problem)}</li>
            ))}
          </ul>
        ) : null}
        {state.step === "asking" || state.step === "ended" ? (
          <GuideLink page="docs/your-computers-everywhere.md">
            How your computers show up on every device
          </GuideLink>
        ) : null}
      </div>
    </Dialog>
  );
}

function SameNumber({ onAnswer }: { onAnswer: (isSame: boolean) => void }) {
  const isReady = usePastStrayPress();
  return (
    <>
      <Button onClick={() => onAnswer(false)}>No, stop</Button>
      <Button variant="primary" disabled={!isReady} onClick={() => onAnswer(true)}>
        Yes, connect
      </Button>
    </>
  );
}

/** It takes the focus itself, so that Enter alone answers nothing. */
function Question({ number, there }: { number: string; there: string }) {
  const question = useRef<HTMLDivElement>(null);
  useEffect(() => question.current?.focus(), []);
  return (
    <div ref={question} tabIndex={-1} role="status" className="flex flex-col gap-3 outline-none">
      <AccessNumber number={number} className="" />
      <p className="font-medium">Does the other device show {grouped(number)} too?</p>
      <p>If it does, this device connects to {there}.</p>
    </div>
  );
}

function Step({ state }: { state: ConnectState }): ReactNode {
  const waiting = namesText(state.waiting);
  const connected = state.connected.length
    ? `${namesText(state.connected)} ${state.connected.length > 1 ? "are" : "is"} connected.`
    : "";
  switch (state.step) {
    case "trying":
    case "connecting":
      return <p role="status">Connecting to {waiting}…</p>;
    case "comparing":
      return <Question number={state.number} there={waiting} />;
    case "asking":
      return (
        <>
          {connected ? <p>{connected}</p> : null}
          <p>Open Whaleshark on a device that is connected to {waiting}.</p>
          <div role="status" className="flex flex-col gap-3">
            {state.number === undefined ? (
              <p className="text-muted">A number shows here once that device is there.</p>
            ) : (
              <>
                <AccessNumber number={state.number} className="" />
                <p>Press “Let in” there if it shows the same number.</p>
              </>
            )}
          </div>
        </>
      );
    case "ended": {
      const text =
        state.end === "connected" || state.end === "problems"
          ? ""
          : state.end === "not-same"
            ? notSameText(state.waiting)
            : endings[state.end];
      return (
        <>
          {connected ? <p role="status">{connected}</p> : null}
          {text ? <p role="status">{text}</p> : null}
        </>
      );
    }
  }
}
