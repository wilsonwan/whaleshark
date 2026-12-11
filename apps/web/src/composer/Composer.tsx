import { Square } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";
import { commandById, runCommand } from "../commands/registry";
import { useCapabilities } from "../new-session/agents";
import { agentRunning } from "../sessions/current";
import { useSource, type Delivery, type QueueEntry } from "../sessions/data";
import type { Session } from "../sessions/model";
import { IconButton } from "../ui/IconButton";
import { getDraft, setDraft } from "./drafts";
import { clearFailure, showFailure, useFailure } from "./failures";
import { MessageField, SendButton, type SendLabel } from "./MessageField";
import { useQueue } from "./queue";
import { QueueList } from "./QueueList";

/** The text as sent: spaces and line breaks trimmed from both ends. */
export const messageText = (text: string) => text.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");

const sendLabels: Record<Delivery, SendLabel> = { start: "Send", steer: "Steer", queue: "Queue" };

/**
  Where the user writes to the agent, at the bottom of the session view, with the queued
  messages above it. Enter sends and Shift+Enter starts a new line. While the agent runs, Enter
  steers the turn when the agent can be steered and queues the message otherwise, Alt+Enter
  always queues, and the button at the right end stops the agent. What the user typed and has
  not sent is kept per session for the life of the page.
*/
export function Composer({ session, onSent }: { session: Session; onSent: () => void }) {
  const source = useSource();
  const [text, setText] = useState(() => getDraft(session.id));
  const field = useRef<HTMLTextAreaElement | null>(null);
  const caretAtEnd = useRef(false);
  const id = session.id;
  const running = agentRunning(session);
  const { steer } = useCapabilities(source, session.agent);
  const message = messageText(text);
  const failure = useFailure(id);
  const { entries, failure: queueFailure } = useQueue(session);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());

  const enterDelivery: Delivery = !running ? "start" : steer ? "steer" : "queue";

  useLayoutEffect(() => {
    const element = field.current;
    if (!caretAtEnd.current || !element) return;
    caretAtEnd.current = false;
    element.setSelectionRange(element.value.length, element.value.length);
  }, [text]);

  const change = (next: string) => {
    setText(next);
    setDraft(id, next);
  };

  const type = (next: string) => {
    change(next);
    clearFailure(id);
  };

  const send = (delivery: Delivery) => {
    if (!message) return;
    change("");
    clearFailure(id);
    field.current?.focus();
    onSent();
    void source.send(id, message, delivery).then((outcome) => {
      if (outcome.ok) return;
      showFailure(id, outcome.failure.message);
      if (getDraft(id) === "") change(message);
    });
  };

  const stop = () => {
    runCommand(commandById("session.stop"));
    field.current?.focus();
  };

  /** Puts the text of a message taken out of the queue into the field, before what is there. */
  const putInField = (taken: string) => {
    const typed = getDraft(id);
    caretAtEnd.current = true;
    change(typed === "" ? taken : `${taken}\n${typed}`);
    field.current?.focus();
  };

  /** Takes the entry out of the queue, once at a time per entry, and goes on when it is out. */
  const take = (entry: QueueEntry, then?: () => void) => {
    if (inFlight.current.has(entry.id)) return;
    inFlight.current.add(entry.id);
    setPending(new Set(inFlight.current));
    clearFailure(id);
    void source.unqueue(id, entry.id).then((outcome) => {
      inFlight.current.delete(entry.id);
      setPending(new Set(inFlight.current));
      if (outcome.ok) then?.();
      else showFailure(id, outcome.failure.message);
      field.current?.focus();
    });
  };

  const edit = (entry: QueueEntry) => take(entry, () => putInField(entry.text));

  const sendNow = (entry: QueueEntry) => {
    take(entry, () => {
      onSent();
      void source.send(id, entry.text, "start").then((outcome) => {
        if (outcome.ok) return;
        showFailure(id, outcome.failure.message);
        putInField(entry.text);
      });
    });
  };

  const editNewest = () => {
    if (text !== "") return false;
    const newest = entries.findLast((entry) => entry.kind === "follow-up");
    if (!newest) return false;
    edit(newest);
    return true;
  };

  const waiting =
    (session.state === "stopped" || session.state === "error") &&
    entries.some((entry) => entry.kind === "follow-up");

  return (
    <div className="flex flex-col gap-2">
      <QueueList
        entries={entries}
        failure={queueFailure}
        waiting={waiting}
        fieldHasText={text !== ""}
        turnRuns={running}
        pending={pending}
        onEdit={edit}
        onSendNow={sendNow}
        onRemove={(entry) => take(entry)}
      />
      <MessageField
        focusKey={id}
        fieldRef={field}
        value={text}
        onChange={type}
        onSend={(queue) => send(queue ? "queue" : enterDelivery)}
        onAltArrowUp={editNewest}
        placeholder="Send a message"
        failure={failure}
        action={
          <>
            {message ? (
              <SendButton label={sendLabels[enterDelivery]} onClick={() => send(enterDelivery)} />
            ) : null}
            {running ? <IconButton label="Stop" icon={<Square />} onClick={stop} /> : null}
          </>
        }
      />
    </div>
  );
}
