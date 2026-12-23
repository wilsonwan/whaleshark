import type { SubagentWord } from "@whaleshark/protocol";
import { OriginLine, useOrigin, type QueueEntry } from "../sessions";
import { Pencil, Send, X } from "lucide-react";
import { useId } from "react";
import { cut } from "../ui/cut";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { waitingWord } from "./waiting-word";

export const rowTextLimit = 300;
export const fullTextLimit = 2000;

export const waitingLine = "Queued messages wait.";

const kindLabels: Record<QueueEntry["kind"], string> = {
  steer: "Steering:",
  "follow-up": "Follow-up:",
  unknown: "Queued:",
};

interface Actions {
  occupied: boolean;
  turnRuns: boolean;
  sendBlocked?: string;
  pending: ReadonlySet<string>;
  onEdit: (entry: QueueEntry) => void;
  onSendNow: (entry: QueueEntry) => void;
  onRemove: (entry: QueueEntry) => void;
}

function EntryRow({ entry, ...actions }: { entry: QueueEntry } & Actions) {
  const descriptionId = useId();
  const sender = useOrigin(entry.from?.session);
  const followUp = entry.kind === "follow-up";
  const busy = actions.pending.has(entry.id);
  return (
    <li
      aria-label={sender ? `Message from ${sender.name}` : undefined}
      aria-describedby={descriptionId}
      className="shrink-0 text-small"
    >
      {sender && <OriginLine label="From" origin={sender} />}
      <div className="flex min-h-7 items-center gap-2">
        <span className="shrink-0 text-muted">{kindLabels[entry.kind]}</span>
        <Tooltip content={<Revealed text={cut(entry.text, fullTextLimit)} />} side="top">
          <span className="min-w-0 flex-1 truncate">
            <Revealed text={cut(entry.text, rowTextLimit)} />
          </span>
        </Tooltip>
        {entry.attachments?.length ? (
          <span className="shrink-0 text-muted">
            +{entry.attachments.length}{" "}
            {entry.attachments.length === 1 ? "attachment" : "attachments"}
          </span>
        ) : null}
        <span id={descriptionId} className="sr-only">
          <Revealed text={cut(entry.text, fullTextLimit)} />
        </span>
        {followUp ? (
          <span className="flex shrink-0 items-center">
            <IconButton
              label="Edit"
              icon={<Pencil />}
              tooltip={actions.occupied ? "Empty the field first to edit this message" : undefined}
              focusableWhenDisabled
              disabled={actions.occupied || busy}
              onClick={() => actions.onEdit(entry)}
            />
            {actions.turnRuns ? null : (
              <IconButton
                label="Send now"
                icon={<Send />}
                tooltip={
                  actions.sendBlocked ??
                  (actions.occupied ? "Empty the field first to send this message now" : undefined)
                }
                focusableWhenDisabled
                disabled={!!actions.sendBlocked || actions.occupied || busy}
                onClick={() => actions.onSendNow(entry)}
              />
            )}
            <RemoveButton entry={entry} {...actions} />
          </span>
        ) : entry.kind === "steer" ? (
          <span className="shrink-0 text-muted">Waiting for the agent</span>
        ) : null}
      </div>
    </li>
  );
}

function RemoveButton({ entry, ...actions }: { entry: QueueEntry } & Actions) {
  return (
    <IconButton
      label="Remove"
      icon={<X />}
      disabled={actions.pending.has(entry.id)}
      onClick={() => actions.onRemove(entry)}
    />
  );
}

function SubagentRow({ word, ...props }: { word: SubagentWord; entry: QueueEntry } & Actions) {
  return (
    <li className="flex min-h-7 shrink-0 items-center gap-2 text-small text-muted">
      <span className="min-w-0 flex-1 truncate">
        {word.kind === "report" ? "Report" : "Question"} of <Revealed text={word.title} /> is
        waiting
      </span>
      {props.entry.kind === "follow-up" && <RemoveButton {...props} />}
    </li>
  );
}

export function QueueList({
  entries,
  failure,
  waiting,
  ...actions
}: {
  entries: readonly QueueEntry[];
  failure: string | null;
  waiting: boolean;
} & Actions) {
  if (entries.length === 0 && !failure) return null;
  return (
    <div className="box-row flex flex-col gap-1">
      {failure ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          <Revealed text={cut(failure, rowTextLimit)} />
        </p>
      ) : null}
      {waiting ? <p className="text-small text-muted">{waitingLine}</p> : null}
      {entries.length > 0 ? (
        <ul aria-label="Queued messages" className="flex max-h-35 flex-col overflow-y-auto">
          {entries.map((entry) => {
            const word = waitingWord(entry);
            return word ? (
              <SubagentRow key={entry.id} word={word} entry={entry} {...actions} />
            ) : (
              <EntryRow key={entry.id} entry={entry} {...actions} />
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
