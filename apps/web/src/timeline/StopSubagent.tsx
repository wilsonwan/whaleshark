import { useCallback, useRef, useState, type RefObject } from "react";
import type { Outcome } from "../sessions/project-actions";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { Revealed } from "../ui/Revealed";

export function StopSubagent({
  name,
  enabled,
  confirm = false,
  stop,
  fallbackFocus,
}: {
  name: string;
  enabled: boolean;
  confirm?: boolean;
  /** Returns undefined when there is nothing left to stop. */
  stop: () => Promise<Outcome<void>> | undefined;
  /** Takes the focus when the button goes away while it has it. */
  fallbackFocus: RefObject<HTMLButtonElement | null>;
}) {
  const sent = useRef(false);
  const [asking, setAsking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const label = pending ? "Stopping…" : "Stop";

  const button = useCallback(
    (element: HTMLButtonElement | null) => {
      if (!element) return;
      return () => {
        if (document.activeElement === element) fallbackFocus.current?.focus();
      };
    },
    [fallbackFocus],
  );

  function send() {
    if (sent.current) return;
    sent.current = true;
    const reply = stop();
    if (!reply) {
      sent.current = false;
      return;
    }
    setPending(true);
    setError(null);
    void reply.then((outcome) => {
      if (outcome.ok) return;
      sent.current = false;
      setPending(false);
      setError(outcome.failure.message);
    });
  }

  return (
    <>
      {enabled ? (
        <Button
          ref={button}
          className="mr-1.5"
          aria-label={`${label} ${name}`}
          aria-busy={pending}
          disabled={pending}
          focusableWhenDisabled
          onClick={() => (confirm ? setAsking(true) : send())}
        >
          {label}
        </Button>
      ) : null}
      {error !== null ? (
        <p
          role="alert"
          className="col-span-full px-1.5 text-small whitespace-pre-wrap text-error wrap-anywhere"
        >
          <Revealed text={error} controls />
        </p>
      ) : null}
      <Dialog
        open={asking && enabled}
        onOpenChange={setAsking}
        title="Stop this subagent?"
        footer={
          <>
            <Button onClick={() => setAsking(false)}>Cancel</Button>
            <Button
              variant="primary"
              onClick={() => {
                setAsking(false);
                send();
              }}
            >
              Stop
            </Button>
          </>
        }
      >
        <p className="text-muted wrap-anywhere">
          <Revealed text={name} controls /> stops where it is. What it has already changed stays.
        </p>
      </Dialog>
    </>
  );
}
