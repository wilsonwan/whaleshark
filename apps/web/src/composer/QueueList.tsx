import { Pencil, Send, X } from "lucide-react";
import { useId } from "react";
import type { QueueEntry } from "../sessions/data";
import { cut } from "../ui/cut";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";

/** What a queued message draws in its row, and in its tooltip and description. */
export const rowTextLimit = 300;
export const fullTextLimit = 2000;

export const waitingLine = "Queued messages wait. They send after the next reply that finishes.";

const kindLabels: Record<QueueEntry["kind"], string> = {
  steer: "Steering:",
  "follow-up": "Follow-up:",
  unknown: "Queued:",
};

interface Actions {
  /** Whether the field holds text, which Edit would replace. */
  fieldHasText: boolean;
  /** Whether a turn runs, when Send now is not offered. */
  turnRuns: boolean;
  /** The entries whose action is on its way. */
  pending: ReadonlySet<string>;
  onEdit: (entry: QueueEntry) => void;
  onSendNow: (entry: QueueEntry) => void;
  onRemove: (entry: QueueEntry) => void;
}

function EntryRow({ entry, ...actions }: { entry: QueueEntry } & Actions) {
  const descriptionId = useId();
  const followUp = entry.kind === "follow-up";
  const busy = actions.pending.has(entry.id);
  return (
    <li aria-describedby={descriptionId} className="flex min-h-7 items-center gap-2 text-small">
      <span className="shrink-0 text-muted">{kindLabels[entry.kind]}</span>
      <Tooltip content={<Revealed text={cut(entry.text, fullTextLimit)} />} side="top">
        <span className="min-w-0 flex-1 truncate">
          <Revealed text={cut(entry.text, rowTextLimit)} />
        </span>
      </Tooltip>
      <span id={descriptionId} className="sr-only">
        <Revealed text={cut(entry.text, fullTextLimit)} />
      </span>
      {followUp ? (
        <span className="flex shrink-0 items-center">
          <IconButton
            label="Edit"
            icon={<Pencil />}
            tooltip={
              actions.fieldHasText ? "Empty the field first to edit this message" : undefined
            }
            focusableWhenDisabled
            disabled={actions.fieldHasText || busy}
            onClick={() => actions.onEdit(entry)}
          />
          {actions.turnRuns ? null : (
            <IconButton
              label="Send now"
              icon={<Send />}
              disabled={busy}
              onClick={() => actions.onSendNow(entry)}
            />
          )}
          <IconButton
            label="Remove"
            icon={<X />}
            disabled={busy}
            onClick={() => actions.onRemove(entry)}
          />
        </span>
      ) : entry.kind === "steer" ? (
        <span className="shrink-0 text-muted">Waiting for the agent</span>
      ) : null}
    </li>
  );
}

/**
  The queued messages above the composer, oldest first, at most five rows high before the list
  scrolls. With `waiting`, a line above them says they wait for a reply to finish.
*/
export function QueueList({
  entries,
  failure,
  waiting,
  ...actions
}: {
  entries: readonly QueueEntry[];
  /** Why the entries could not be read, drawn above them. */
  failure: string | null;
  waiting: boolean;
} & Actions) {
  if (entries.length === 0 && !failure) return null;
  return (
    <div className="flex flex-col gap-1 px-3">
      {failure ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          <Revealed text={cut(failure, rowTextLimit)} />
        </p>
      ) : null}
      {waiting ? <p className="text-small text-muted">{waitingLine}</p> : null}
      {entries.length > 0 ? (
        <ul aria-label="Queued messages" className="flex max-h-35 flex-col overflow-y-auto">
          {entries.map((entry) => (
            <EntryRow key={entry.id} entry={entry} {...actions} />
          ))}
        </ul>
      ) : null}
    </div>
  );
}
