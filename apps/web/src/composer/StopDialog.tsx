import type { Session } from "../sessions/model";
import { families, runningBelow } from "../sessions/subagents";
import { useSource, useConnection, type ConnectionStatus } from "../sessions/data";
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

export function heldWork(session: Session, children: readonly Session[]) {
  const holds = [session, ...children].flatMap((row) =>
    row.hold ? [[row.id, row.hold.reason, row.hold.until]] : [],
  );
  return holds.length ? JSON.stringify(holds) : null;
}

export function captureStopTarget() {
  const opened = openedSession();
  const connection = opened?.source.getConnection();
  return () => {
    const current = openedSession();
    return (
      !!current &&
      current.source === opened?.source &&
      current.session.id === opened.session.id &&
      current.source.getConnection() === connection
    );
  };
}

export function stopAgent() {
  const opened = openedSession();
  if (!opened) return;
  if (
    heldWork(
      opened.session,
      runningBelow(families(opened.source.getState()?.sessions), opened.session.id),
    )
  )
    ask?.();
  else stop(opened.source, opened.session.id);
}

export function StopDialog({
  session,
  machine,
  hold,
}: {
  session: string;
  machine: string;
  hold: string;
}) {
  const source = useSource();
  const connection = useConnection();
  const [asked, setAsked] = useState<ConnectionStatus | null>(null);
  const open = asked !== null && asked === connection;
  const setOpen = (value: boolean) => setAsked(value ? connection : null);
  useLayoutEffect(() => {
    ask = () => setAsked(connection);
    return () => {
      ask = null;
    };
  }, [connection]);
  const confirm = () => {
    setOpen(false);
    const current = openedSession();
    if (
      open &&
      current?.session.id === session &&
      machineOf(current.source.getConnection()) === machine &&
      current.source === source &&
      current.source.getConnection() === asked &&
      heldWork(current.session, runningBelow(families(source.getState()?.sessions), session)) ===
        hold
    )
      stop(current.source, session);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={setOpen}
      title="Stop the background work?"
      description="Stop ends the hold and interrupts any running turn. If no turn is running, it closes the agent’s process. Stop also includes running subagents."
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
