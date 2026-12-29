import { X } from "lucide-react";
import { useLayoutEffect, useEffect, useEffectEvent, useId, useState } from "react";
import type { AgentCapabilities, QueueEntry } from "../sessions";
import { Button } from "../ui/Button";
import { cut } from "../ui/cut";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import {
  changeLeftText,
  keepEdit,
  editDraft,
  readyFiles,
  unsavedText,
  type Draft,
  type KeptWhy,
} from "./drafts";
import { hasComment, nameOfExcerpts } from "./excerpts";
import { useLeaving } from "./leaving";
import {
  arrivedAs,
  canChange,
  placementKey,
  restoreIndex,
  type Removed,
  type Shown,
  type unsentFor,
} from "./unsent";
import { fullText, type UnsentMessage } from "./unsent-store";
import { EditedRow, RemovedRow, rowTextLimit } from "./WaitingRow";

const words: Partial<Record<Shown["state"], string>> = {
  tried: "Sending…",
  unsure: "May not have arrived",
};

/** Whether the message stands here, and not as a bubble in the conversation. */
const isRow = (message: Shown) => canChange(message) || message.delivery === "queue";

export const heldRows = (order: readonly Shown[], entries: readonly QueueEntry[]) =>
  order.filter((message) => isRow(message) && !entries.some((entry) => arrivedAs(message, entry)));

/** What names a message that was sent with nothing in its box but a comment on quoted words. */
export const nameOfHeld = (message: Shown | undefined) =>
  message && !message.text && hasComment(message.excerpts)
    ? nameOfExcerpts(message.excerpts)
    : undefined;

const asEntry = (message: UnsentMessage): QueueEntry => ({
  id: message.key,
  kind: "follow-up",
  text: message.text,
  attachments: message.files,
  at: message.at,
});

/** The messages that wait on this device, or that the server has not confirmed. */
export function HeldMessages({
  unsent,
  messages,
  entries,
  draft,
  capabilities,
  onChange,
  sendBlocked,
  onDone,
  folded,
  onBusy,
}: {
  unsent: ReturnType<typeof unsentFor>;
  messages: readonly Shown[];
  /** What waits on the server, where a message may stand already. */
  entries: readonly QueueEntry[];
  draft: Draft;
  capabilities: AgentCapabilities;
  /** Called when something may go out that could not before. */
  onChange: () => void;
  sendBlocked?: string | undefined;
  onDone: () => void;
  folded: boolean;
  onBusy: (busy: boolean) => void;
}) {
  const ids = useId();
  const [editing, setEditing] = useState<{ message: UnsentMessage; draft: Draft }>();
  const [removals, setRemovals] = useState<readonly (Removed & { retry?: boolean })[]>([]);
  const [failedRemoval, setFailedRemoval] = useState<string>();
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    if (failedRemoval && !messages.some((row) => row.key === failedRemoval && canChange(row)))
      setFailedRemoval(undefined);
  }, [failedRemoval, messages]);
  const edited = editing?.message.key;
  const holdBack = useEffectEvent((key: string, holds: boolean) => {
    unsent.edit(key, holds);
    if (!holds) onChange();
  });
  useEffect(() => {
    if (edited === undefined) return;
    holdBack(edited, true);
    return () => holdBack(edited, false);
  }, [edited]);

  const trackRemovals = useEffectEvent((next: readonly Removed[]) => {
    const previous = unsent.removals;
    unsent.removals = next;
    if (next.length < previous.length) onChange();
  });
  useLayoutEffect(() => trackRemovals(removals), [removals]);
  const endRemovals = useEffectEvent(() => {
    if (!removals.length) return;
    setRemovals([]);
    unsent.removals = [];
    if (edited === undefined) onChange();
  });
  useLayoutEffect(() => () => endRemovals(), []);

  const loseEdit = (why: KeptWhy) => {
    if (editing) keepEdit(draft, editing.draft, editing.message.text, why, editing.message.files);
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

  const order = [...messages];
  for (const removal of removals.toReversed()) {
    order.splice(restoreIndex(order, removal), 0, removal.message);
  }
  const protectedRow = !!editing || removals.length > 0 || !!failure || !!failedRemoval;
  useLayoutEffect(() => {
    onBusy(protectedRow);
  }, [onBusy, protectedRow]);
  const rows = heldRows(order, entries);
  if (!rows.length) return null;
  const waits = rows.some(({ state }) => state === "waiting");

  const drop = (key: string) => setRemovals((all) => all.filter((row) => row.message.key !== key));
  const stopEditing = () => {
    setEditing(undefined);
    setFailure(null);
    onDone();
  };
  return (
    <div
      hidden={folded && !protectedRow}
      className="box-row flex flex-col gap-1 [&[hidden]]:hidden"
    >
      {(failure || failedRemoval) && (
        <p role="alert" className="text-small text-error">
          {failure ?? "The message could not be removed. Free some space and try again."}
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
                  if (!unsent.putBack(removal)) {
                    setRemovals((all) =>
                      all.map((row) => (row === removal ? { ...row, retry: true } : row)),
                    );
                    setFailure(
                      "The message could not be restored. Free some space and try Undo again.",
                    );
                    return;
                  }
                  setFailure(null);
                  drop(key);
                }}
                onEnd={() => {
                  if (!removal.retry) drop(key);
                }}
              />
            );
          const mine = canChange(message) ? (message as UnsentMessage) : null;
          if (mine && editing && edited === key)
            return (
              <EditedRow
                key={key}
                entry={asEntry(mine)}
                draft={editing.draft}
                capabilities={capabilities}
                onChange={() => setFailure(null)}
                onSave={() => {
                  const { text, chips } = editing.draft.read();
                  const problem = unsent.replace(key, text, readyFiles(chips));
                  if (problem === null) stopEditing();
                  else if (problem) setFailure(problem);
                  return Promise.resolve();
                }}
                onCancel={stopEditing}
              />
            );
          const text = (
            <span id={ids + key} className="min-w-0 flex-1 truncate">
              <Revealed text={cut(nameOfHeld(message) ?? fullText(message), rowTextLimit)} />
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
                    setEditing({
                      message: mine,
                      draft: editDraft(mine.text, mine.files, mine.excerpts),
                    });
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
                  disabled={!!sendBlocked}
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
                    if (!unsent.remove(key)) {
                      setFailedRemoval(key);
                      return;
                    }
                    const index = order.indexOf(message);
                    const keys = order.map(placementKey);
                    const before = keys.slice(0, index);
                    const after = keys.slice(index + 1);
                    setRemovals((all) => [...all, { message: mine, before, after }]);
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
