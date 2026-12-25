import { X } from "lucide-react";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type { QueueEntry } from "../sessions";
import { Button } from "../ui/Button";
import { cut } from "../ui/cut";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { changeLeftText, keepWords, unsavedText, type Draft, type KeptWhy } from "./drafts";
import { useLeaving } from "./leaving";
import { tooLong } from "./length";
import { arrivedAs, canChange, type Shown, type unsentFor } from "./unsent";
import { fullText, type UnsentMessage } from "./unsent-store";
import { EditedRow, RemovedRow, rowTextLimit } from "./WaitingRow";

const words: Partial<Record<Shown["state"], string>> = {
  tried: "Sending…",
  unsure: "May not have arrived",
};

/** Whether the message stands here, and not as a bubble in the conversation. */
const isRow = (message: Shown) => canChange(message) || message.delivery === "queue";

const asEntry = (message: UnsentMessage): QueueEntry => ({
  id: message.key,
  kind: "follow-up",
  text: message.text,
  attachments: message.files,
  at: message.at,
});

interface Removed {
  message: UnsentMessage;
  after: readonly string[];
}

/** The messages that wait on this device, or that the server has not confirmed. */
export function HeldMessages({
  unsent,
  messages,
  entries,
  draft,
  onChange,
  onDone,
}: {
  unsent: ReturnType<typeof unsentFor>;
  messages: readonly Shown[];
  /** What waits on the server, where a message may stand already. */
  entries: readonly QueueEntry[];
  draft: Draft;
  /** Called when something may go out that could not before. */
  onChange: () => void;
  onDone: () => void;
}) {
  const ids = useId();
  const [editing, setEditing] = useState<UnsentMessage>();
  const written = useRef("");
  const [removals, setRemovals] = useState<readonly Removed[]>([]);
  const [failure, setFailure] = useState<string | null>(null);
  const edited = editing?.key;
  const holdBack = useEffectEvent((key: string, holds: boolean) => {
    unsent.edit(key, holds);
    if (!holds) onChange();
  });
  useEffect(() => {
    if (edited === undefined) return;
    holdBack(edited, true);
    return () => holdBack(edited, false);
  }, [edited]);

  const loseEdit = (why: KeptWhy) => {
    const text = written.current;
    if (editing && text !== editing.text) keepWords(draft, text, why);
    setEditing(undefined);
    setFailure(null);
  };
  const loseMessage = useEffectEvent(() => loseEdit({ note: changeLeftText }));
  useLeaving(() => loseEdit({ failure: unsavedText }));
  const editedIsGone =
    editing && !messages.some((message) => message.key === edited && canChange(message));
  useEffect(() => {
    if (editedIsGone) loseMessage();
  }, [editedIsGone]);

  const rows: Shown[] = messages.filter(
    (message) => isRow(message) && !entries.some((entry) => arrivedAs(message, entry)),
  );
  for (const { message, after } of removals.toReversed()) {
    const next = after.map((key) => rows.findIndex((row) => row.key === key));
    rows.splice(next.find((at) => at >= 0) ?? rows.length, 0, message);
  }
  if (!rows.length) return null;
  const waits = rows.some(({ state }) => state === "waiting");

  const drop = (key: string) => setRemovals((all) => all.filter((row) => row.message.key !== key));
  const stopEditing = () => {
    setEditing(undefined);
    setFailure(null);
    onDone();
  };
  return (
    <div className="box-row flex flex-col gap-1">
      {failure && (
        <p role="alert" className="text-small text-error">
          {failure}
        </p>
      )}
      {waits && (
        <p id={ids + "waits"} className="text-meta text-muted">
          Not sent yet
        </p>
      )}
      <ul
        aria-label="Messages that are not sent"
        aria-describedby={waits ? ids + "waits" : undefined}
        className={`flex flex-col overflow-y-auto ${editing ? "max-h-72" : "max-h-28"}`}
      >
        {rows.map((message) => {
          const { key } = message;
          const removal = removals.find((row) => row.message.key === key);
          if (removal)
            return (
              <RemovedRow
                key={`removed ${key}`}
                onUndo={() => {
                  drop(key);
                  unsent.putBack(removal.message, removal.after);
                  onChange();
                }}
                onEnd={() => drop(key)}
              />
            );
          const mine = canChange(message) ? (message as UnsentMessage) : null;
          if (mine && edited === key)
            return (
              <EditedRow
                key={key}
                entry={asEntry(mine)}
                written={(text) => {
                  written.current = text;
                  setFailure(null);
                }}
                onSave={(text, files) => {
                  const problem = tooLong(text, message.excerpts);
                  setFailure(problem);
                  if (!problem && unsent.replace(key, text, files)) stopEditing();
                  return Promise.resolve();
                }}
                onCancel={stopEditing}
              />
            );
          const text = (
            <span id={ids + key} className="min-w-0 flex-1 truncate">
              <Revealed text={cut(fullText(message), rowTextLimit)} />
            </span>
          );
          return (
            <li key={key} className="flex min-h-8 shrink-0 items-center gap-1 text-small">
              {mine ? (
                <button
                  type="button"
                  aria-label="Edit"
                  aria-describedby={ids + key}
                  className="flex min-h-7 min-w-0 flex-1 cursor-text items-center rounded-row text-left"
                  onClick={() => {
                    if (editing) loseEdit({ failure: unsavedText });
                    written.current = mine.text;
                    setEditing(mine);
                  }}
                >
                  {text}
                </button>
              ) : (
                text
              )}
              {message.files.length > 0 && (
                <span className="shrink-0 text-muted">
                  +{message.files.length}{" "}
                  {message.files.length === 1 ? "attachment" : "attachments"}
                </span>
              )}
              {words[message.state] && (
                <span className="shrink-0 text-muted">{words[message.state]}</span>
              )}
              {message.state === "unsure" && (
                <Button
                  variant="quiet"
                  size="small"
                  className="text-accent!"
                  onClick={() => {
                    unsent.again(key);
                    onChange();
                  }}
                >
                  Send again
                </Button>
              )}
              {mine && (
                <IconButton
                  label="Remove"
                  icon={<X />}
                  onClick={() => {
                    const after = rows.slice(rows.indexOf(message) + 1).map((row) => row.key);
                    setRemovals((all) => [...all, { message: mine, after }]);
                    unsent.remove(key);
                    onDone();
                  }}
                />
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
