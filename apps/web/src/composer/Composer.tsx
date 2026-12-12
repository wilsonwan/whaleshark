import type { Attachment } from "@whaleshark/protocol";
import { Square } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { commandById, runCommand } from "../commands/registry";
import { useCapabilities } from "../new-session/agents";
import { agentRunning } from "../sessions/current";
import { useSource, type Delivery, type QueueEntry } from "../sessions/data";
import type { Session } from "../sessions/model";
import { IconButton } from "../ui/IconButton";
import { machineOf, readyFiles, uploaded, useDraft } from "./drafts";
import { blockedBy } from "./attachments";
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
  const { draft, machine, text, chips } = useDraft(session.id);
  const reason = blockedBy(chips);
  const field = useRef<HTMLTextAreaElement | null>(null);
  const caretAtEnd = useRef(false);
  const id = session.id;
  const running = agentRunning(session);
  const capabilities = useCapabilities(source, session.agent);
  const message = messageText(text);
  const failure = useFailure(id);
  const { entries, failure: queueFailure } = useQueue(session);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const inFlight = useRef(new Set<string>());
  const unqueuing = useRef(new Set<string>());
  const listed = useRef(entries);
  listed.current = entries;

  const showPending = () => setPending(new Set(inFlight.current));

  useEffect(() => {
    const ids = new Set(entries.map((entry) => entry.id));
    let gone = false;
    for (const taken of inFlight.current) {
      if (!ids.has(taken) && !unqueuing.current.has(taken)) {
        inFlight.current.delete(taken);
        gone = true;
      }
    }
    if (gone) showPending();
  }, [entries]);

  const enterDelivery: Delivery = !running ? "start" : capabilities.steer ? "steer" : "queue";

  useLayoutEffect(() => {
    const element = field.current;
    if (!caretAtEnd.current || !element) return;
    caretAtEnd.current = false;
    element.setSelectionRange(element.value.length, element.value.length);
  }, [text]);

  const type = (next: string) => {
    draft.update({ text: next });
    clearFailure(id);
  };

  const deliver = (text: string, delivery: Delivery, files: readonly Attachment[]) => {
    onSent();
    const sent = files.length
      ? source.send(
          id,
          text,
          delivery,
          files.map((file) => file.id),
        )
      : source.send(id, text, delivery);
    void sent.then((outcome) => {
      if (outcome.ok) return;
      if (!draft.occupied) draft.update({ text, chips: uploaded(files, outcome.failure) });
      if (machineOf(source.getConnection()) === machine) showFailure(id, outcome.failure.message);
    });
  };

  const send = (delivery: Delivery) => {
    const { text, chips } = draft.read();
    const current = messageText(text);
    if ((!current && !chips.length) || blockedBy(chips)) return;
    const files = readyFiles(chips);
    draft.update({ text: "", chips: [] });
    clearFailure(id);
    field.current?.focus();
    deliver(current, delivery, files);
  };

  const stop = () => {
    runCommand(commandById("session.stop"));
    field.current?.focus();
  };

  const take = (entry: QueueEntry, action: "remove" | "edit" | "send") => {
    if (inFlight.current.has(entry.id)) return;
    if (action === "edit") {
      if (draft.occupied) return;
      draft.update({ editing: true });
    }
    inFlight.current.add(entry.id);
    unqueuing.current.add(entry.id);
    showPending();
    clearFailure(id);
    void source.unqueue(id, entry.id).then((outcome) => {
      unqueuing.current.delete(entry.id);
      const stillListed = listed.current.some((candidate) => candidate.id === entry.id);
      if (!outcome.ok || !stillListed) {
        inFlight.current.delete(entry.id);
        showPending();
      }
      if (action === "edit") {
        if (outcome.ok) {
          caretAtEnd.current = true;
          const text = [entry.text, draft.read().text].filter(Boolean).join("\n");
          draft.update({ text, chips: uploaded(entry.attachments), editing: false });
        } else draft.update({ editing: false });
      }
      if (machineOf(source.getConnection()) !== machine) return;
      if (!outcome.ok) showFailure(id, outcome.failure.message);
      else if (action === "send") deliver(entry.text, "start", entry.attachments ?? []);
      field.current?.focus();
    });
  };

  const edit = (entry: QueueEntry) => take(entry, "edit");

  const editNewest = () => {
    if (draft.occupied) return false;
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
        occupied={draft.occupied}
        turnRuns={running}
        pending={pending}
        onEdit={edit}
        onSendNow={(entry) => take(entry, "send")}
        onRemove={(entry) => take(entry, "remove")}
      />
      <MessageField
        key={machine}
        draft={draft}
        target={{ session: id }}
        capabilities={capabilities}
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
            {message || chips.length ? (
              <SendButton
                reason={reason}
                label={sendLabels[enterDelivery]}
                onClick={() => send(enterDelivery)}
              />
            ) : null}
            {running ? <IconButton label="Stop" icon={<Square />} onClick={stop} /> : null}
          </>
        }
      />
    </div>
  );
}
