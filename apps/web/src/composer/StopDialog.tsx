import { families, runningBelow } from "../sessions/subagents";
import { actionState, useSource, useConnection, type ConnectionStatus } from "../sessions/data";
import { useLayoutEffect, useState } from "react";
import { agentRunning, openedSession } from "../sessions/current";
import type { SessionSource } from "../sessions/data";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { asksFirst } from "../settings/confirmations";
import { machineOf, sessionDraft } from "./drafts";

let ask: ((source: SessionSource, id: string, hold: string) => void) | null = null;

function stop(source: SessionSource, id: string) {
  const draft = sessionDraft(source, id);
  void source.stop(id).then((outcome) => {
    if (!outcome.ok) draft.update({ failure: outcome.failure.message });
  });
}

function heldWork(source: SessionSource, connection: ConnectionStatus, id: string) {
  const tree = families(actionState(source, connection)?.sessions);
  const session = tree.directory.get(id);
  if (!session) return;
  const children = runningBelow(tree, id);
  if (!agentRunning(session) && !children.length) return;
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
  const { source, session } = opened;
  const hold = heldWork(source, source.getConnection(), session.id);
  if (hold === undefined) return;
  if (hold !== null && asksFirst("stopAgent")) ask?.(source, session.id, hold);
  else stop(source, session.id);
}

export function StopDialog({ session, machine }: { session: string; machine: string }) {
  const source = useSource();
  const connection = useConnection();
  const [asked, setAsked] = useState<{ connection: ConnectionStatus; hold: string } | null>(null);
  const open =
    asked !== null &&
    asked.connection === connection &&
    heldWork(source, connection, session) === asked.hold;
  const close = () => setAsked(null);
  useLayoutEffect(() => {
    ask = (target, id, hold) => {
      if (source === target && session === id && source.getConnection() === connection)
        setAsked({ connection, hold });
    };
    return () => {
      ask = null;
    };
  }, [source, session, connection]);
  useLayoutEffect(() => {
    if (asked && !open) setAsked(null);
  }, [asked, open]);
  const confirm = () => {
    close();
    const current = openedSession();
    if (
      open &&
      current?.session.id === session &&
      machineOf(current.source.getConnection()) === machine &&
      current.source === source &&
      heldWork(source, connection, session) === asked.hold
    )
      stop(current.source, session);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={close}
      title="Stop the background work?"
      description="Stop ends the hold and interrupts any running turn. If no turn is running, it closes the agent’s process. Stop also includes running subagents."
      footer={
        <>
          <Button onClick={close}>Cancel</Button>
          <Button variant="primary" onClick={confirm}>
            Stop
          </Button>
        </>
      }
    />
  );
}
