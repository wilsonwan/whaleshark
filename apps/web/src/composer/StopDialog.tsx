import {
  families,
  runningBelow,
  actionState,
  useSource,
  useConnection,
  type ConnectionStatus,
  type SessionSource,
} from "../sessions";
import { useLayoutEffect, useState } from "react";
import { agentRunning, currentConversation, listedSession } from "../sessions/current";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { asksFirst } from "../settings/confirmations";
import { machineOf, sessionDraft } from "./drafts";

type Ask = (source: SessionSource, id: string, hold: string, stop: () => void) => void;

const mounted = new Set<Ask>();

function stopNow(source: SessionSource, id: string) {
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
  const opened = currentConversation();
  const connection = opened?.source.getConnection();
  return () => {
    const current = currentConversation();
    return (
      !!current &&
      current.source === opened?.source &&
      current.session.id === opened.session.id &&
      current.source.getConnection() === connection
    );
  };
}

/**
 * Stops the agent of a session, once the person agrees where that ends held work. A `stop` of the
 * caller's own does it in place of the usual one, which shows a failure in the message box.
 */
export function stopSession(source: SessionSource, id: string, stop = () => stopNow(source, id)) {
  const hold = heldWork(source, source.getConnection(), id);
  if (hold === undefined) return;
  if (hold !== null && asksFirst("stopAgent"))
    for (const ask of mounted) ask(source, id, hold, stop);
  else stop();
}

export function stopAgent() {
  const current = currentConversation();
  if (current) stopSession(current.source, current.session.id);
}

export function StopDialog({ session, machine }: { session: string; machine: string }) {
  const source = useSource();
  const connection = useConnection();
  const [asked, setAsked] = useState<{
    connection: ConnectionStatus;
    hold: string;
    stop: () => void;
  } | null>(null);
  const open =
    asked !== null &&
    asked.connection === connection &&
    heldWork(source, connection, session) === asked.hold;
  const close = () => setAsked(null);
  useLayoutEffect(() => {
    const ask: Ask = (target, id, hold, stop) => {
      if (source === target && session === id && source.getConnection() === connection)
        setAsked({ connection, hold, stop });
    };
    mounted.add(ask);
    return () => {
      mounted.delete(ask);
    };
  }, [source, session, connection]);
  useLayoutEffect(() => {
    if (asked && !open) setAsked(null);
  }, [asked, open]);
  const confirm = () => {
    close();
    if (
      open &&
      listedSession(session)?.source === source &&
      machineOf(source.getConnection()) === machine &&
      heldWork(source, connection, session) === asked.hold
    )
      asked.stop();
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
