import { Check } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../../ui/Button";
import { cx } from "../../ui/classes";
import { Dialog } from "../../ui/Dialog";
import { restart } from "../acts";
import { useSettings } from "./context";
import { Row } from "./Row";

const doneMs = 5000;

/** Restarts the coordinator, after a question. */
export function Restart() {
  const { project, locked, isWide } = useSettings();
  const { data, isBusy, isRestarting, store } = project;
  const [isAsking, setAsking] = useState(false);
  const [isDone, setDone] = useState(false);
  const [failure, setFailure] = useState("");
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!isDone) return;
    const timer = setTimeout(() => setDone(false), doneMs);
    return () => clearTimeout(timer);
  }, [isDone]);
  if (!store.snapshot().restarts) return null;
  const refusal =
    locked === "away"
      ? "Its computer is not connected."
      : locked === "archived"
        ? "This project is archived."
        : data.pausedAt
          ? "This project is paused."
          : data.session === null
            ? "The coordinator has not started yet."
            : undefined;
  const isOff = refusal !== undefined || isBusy || isRestarting;
  async function run() {
    setAsking(false);
    setDone(false);
    setFailure("");
    const text = await restart(project);
    setFailure(text);
    setDone(!text);
  }
  return (
    <Row
      label="Restart the coordinator"
      hint={refusal ?? "Try this when it no longer answers in the chat."}
      failure={failure}
    >
      {(_, hint) => (
        <span className={cx("flex items-center", isWide && "flex-row-reverse")}>
          <Button
            ref={button}
            aria-describedby={hint}
            disabled={isOff}
            focusableWhenDisabled
            onClick={() => setAsking(true)}
          >
            {isRestarting ? "Restarting…" : "Restart"}
          </Button>
          <span role="status" className="text-small text-muted">
            {isDone && (
              <span className="flex items-center gap-1.5 px-3">
                <Check aria-hidden className="size-3.5 shrink-0 stroke-2 text-done" />
                Restarted
              </span>
            )}
          </span>
          {isAsking && (
            <Question
              isOff={isOff}
              finalFocus={() => button.current ?? true}
              onRestart={() => void run()}
              onClose={() => setAsking(false)}
            />
          )}
        </span>
      )}
    </Row>
  );
}

function Question({
  isOff,
  finalFocus,
  onRestart,
  onClose,
}: {
  isOff: boolean;
  finalFocus: () => HTMLElement | true;
  onRestart: () => void;
  onClose: () => void;
}) {
  const confirm = useRef<HTMLButtonElement>(null);
  return (
    <Dialog
      open
      title="Restart the coordinator?"
      initialFocus={confirm}
      finalFocus={finalFocus}
      onOpenChange={(open) => !open && onClose()}
      footer={
        <>
          <Button variant="quiet" onClick={onClose}>
            Cancel
          </Button>
          <Button
            ref={confirm}
            variant="primary"
            disabled={isOff}
            focusableWhenDisabled
            onClick={onRestart}
          >
            Restart
          </Button>
        </>
      }
    >
      It is back in a few seconds. What it is doing now is cut off, and then it goes on. Threads
      keep working.
    </Dialog>
  );
}
