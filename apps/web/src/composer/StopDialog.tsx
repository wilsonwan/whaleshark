import type { SessionHold } from "@whaleshark/protocol";
import { useLayoutEffect, useState } from "react";
import { openedSession } from "../sessions/current";
import type { SessionSource } from "../sessions/data";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { machineOf, sessionDraft } from "./drafts";

let ask: (() => void) | null = null;

function stop(source: SessionSource, id: string) {
  const draft = sessionDraft(source, id);
  void source.stop(id).then((outcome) => {
    if (!outcome.ok) draft.update({ failure: outcome.failure.message });
  });
}

export function stopAgent() {
  const opened = openedSession();
  if (!opened) return;
  if (opened.session.hold) ask?.();
  else stop(opened.source, opened.session.id);
}

export function StopDialog({
  session,
  machine,
  hold,
}: {
  session: string;
  machine: string;
  hold: SessionHold;
}) {
  const [open, setOpen] = useState(false);
  useLayoutEffect(() => {
    ask = () => setOpen(true);
    return () => {
      ask = null;
    };
  }, []);
  const confirm = () => {
    setOpen(false);
    const current = openedSession();
    if (
      open &&
      current?.session.id === session &&
      machineOf(current.source.getConnection()) === machine &&
      current.session.hold?.reason === hold.reason &&
      current.session.hold.until === hold.until
    )
      stop(current.source, session);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="Stop the background work?"
      description="Stop ends the hold and interrupts any running turn. If no turn is running, it closes the agent’s process."
      footer={
        <>
          <Button onClick={() => setOpen(false)}>Cancel</Button>
          <Button variant="primary" onClick={confirm}>
            Stop
          </Button>
        </>
      }
    />
  );
}
