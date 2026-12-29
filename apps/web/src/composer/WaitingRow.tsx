import { submitOnReturn, useReturnStartsLine } from "./return-key";
import { type SubagentWord, maxMessageLength } from "@whaleshark/protocol";
import { GripVertical, X } from "lucide-react";
import { useSyncExternalStore, useId, useLayoutEffect, useRef, useState } from "react";
import { OriginLine, useOrigin, type AgentCapabilities, type QueueEntry } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { cut } from "../ui/cut";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { AttachmentChips } from "./AttachmentChips";
import type { Draft } from "./drafts";
import { hasComment } from "./excerpts";
import { usePaste } from "./paste";
import { useUndoTime } from "./removals";
import { waitingWord } from "./waiting-word";

export const rowTextLimit = 300;
export const fullTextLimit = 2000;
export const stopAndSendHint = "Stops what runs now, then sends this message at once";

export interface RowActions {
  /** Changes the message. Absent where this message cannot be changed. */
  edit?: () => void;
  /** Absent where the agent cannot take a message now. */
  send?: () => void;
  /** Whether sending ends what the agent does now. */
  stopsFirst?: boolean;
  sendBlocked?: string;
  remove: () => void;
  /** Absent when there is nothing to move it past. */
  move?: { place: string; drag: (event: { clientY: number }) => void; step: (by: -1 | 1) => void };
}

const rowLook = "flex min-h-8 shrink-0 items-center gap-1 text-small";

function wordText({ kind }: SubagentWord) {
  return kind === "report" ? "Report" : "Question";
}

export function WaitingRow({
  entry,
  below,
  busy,
  dragged,
  actions,
}: {
  entry: QueueEntry;
  below?: React.ReactNode;
  busy: boolean;
  dragged: boolean;
  /** Null for a message the agent already has, or of a kind this app does not know. */
  actions: RowActions | null;
}) {
  const descriptionId = useId();
  const sender = useOrigin(entry.from?.session);
  const word = waitingWord(entry);
  const shown = (
    <span className="min-w-0 flex-1 truncate">
      <Revealed text={cut(entry.text, rowTextLimit)} />
    </span>
  );
  const files = entry.attachments?.length ?? 0;
  const move = actions?.move;
  return (
    <li
      data-entry={entry.id}
      data-kind={entry.kind}
      aria-label={sender && !word ? `Message from ${sender.name}` : undefined}
      aria-describedby={word ? undefined : descriptionId}
      className={cx("group shrink-0 rounded-row", dragged && "bg-control")}
    >
      {entry.held && entry.kind === "follow-up" && (
        <div className="text-muted text-sm">Delivery uncertain. Use Send now to retry.</div>
      )}
      {sender && !word && <OriginLine label="From" origin={sender} />}
      <div className={rowLook}>
        {move && (
          <IconButton
            label={`Move, ${move.place}`}
            tooltip="Drag, or press Up or Down"
            icon={<GripVertical />}
            focusableWhenDisabled
            disabled={busy}
            className="-ml-2 cursor-grab touch-none opacity-60 group-hover:opacity-100 focus-visible:opacity-100 active:cursor-grabbing"
            onKeyDown={(event) => {
              const by = { ArrowUp: -1 as const, ArrowDown: 1 as const }[event.key];
              if (!by) return;
              event.preventDefault();
              move.step(by);
            }}
            onPointerDown={(event) => {
              if (event.button === 0) move.drag(event);
            }}
          />
        )}
        {word ? (
          <span className="min-w-0 flex-1 truncate text-muted">
            {wordText(word)} of <Revealed text={word.title} /> is waiting
          </span>
        ) : actions?.edit ? (
          <Tooltip content={<Revealed text={cut(entry.text, fullTextLimit)} />} side="top">
            <button
              type="button"
              aria-label="Edit"
              aria-describedby={descriptionId}
              disabled={busy}
              onClick={actions.edit}
              className="flex min-h-7 min-w-0 flex-1 cursor-text items-center rounded-row text-left"
            >
              {shown}
            </button>
          </Tooltip>
        ) : (
          <Tooltip content={<Revealed text={cut(entry.text, fullTextLimit)} />} side="top">
            {shown}
          </Tooltip>
        )}
        {files > 0 && (
          <span className="shrink-0 text-muted">
            +{files} {files === 1 ? "attachment" : "attachments"}
          </span>
        )}
        {!word && (
          <span id={descriptionId} className="sr-only">
            <Revealed text={cut(entry.text, fullTextLimit)} />
          </span>
        )}
        {entry.kind === "steer" && (
          <span className="shrink-0 text-muted">Waiting for the agent</span>
        )}
        {actions?.send && !word && (
          <SendNow
            stopsFirst={actions.stopsFirst}
            blocked={actions.sendBlocked}
            busy={busy}
            onClick={actions.send}
          />
        )}
        {actions && (
          <IconButton label="Remove" icon={<X />} disabled={busy} onClick={actions.remove} />
        )}
      </div>
      {below}
    </li>
  );
}

function SendNow({
  stopsFirst,
  blocked,
  busy,
  onClick,
}: {
  stopsFirst?: boolean;
  blocked?: string;
  busy: boolean;
  onClick: () => void;
}) {
  const button = (
    <Button
      variant="quiet"
      size="small"
      className="text-accent!"
      focusableWhenDisabled
      disabled={!!blocked || busy}
      onClick={onClick}
    >
      {stopsFirst ? "Stop and send" : "Send now"}
    </Button>
  );
  const hint = blocked ?? (stopsFirst ? stopAndSendHint : undefined);
  return hint ? <Tooltip content={hint}>{button}</Tooltip> : button;
}

export function RemovedRow({
  onUndo,
  onEnd,
  className,
}: {
  onUndo: () => void;
  onEnd: () => void;
  className?: string;
}) {
  const [held, setHeld] = useState(false);
  useUndoTime(held, onEnd);
  return (
    <li
      className={cx(rowLook, "text-muted", className)}
      onPointerEnter={() => setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span role="status">Removed</span>
      <span aria-hidden>·</span>
      <Button variant="quiet" size="small" className="text-accent!" onClick={onUndo}>
        Undo
      </Button>
    </li>
  );
}

export function EditedRow({
  entry,
  conflict,
  onSave,
  onCancel,
  draft,
  capabilities,
  onChange,
}: {
  entry: QueueEntry;
  conflict?: QueueEntry;
  /** Resolves once the change is made or refused. */
  onSave: () => Promise<void>;
  onCancel: () => void;
  draft: Draft;
  capabilities: AgentCapabilities;
  onChange?: () => void;
}) {
  const startsLine = useReturnStartsLine();
  const field = useRef<HTMLTextAreaElement>(null);
  const {
    text,
    excerpts,
    chips: files,
    failure,
  } = useSyncExternalStore(draft.subscribe, draft.read);
  useLayoutEffect(() => () => draft.dropUploads(), [draft]);
  const [saving, setSaving] = useState(false);
  const change = (text: string, chips = draft.read().chips) => {
    draft.update({ text, chips, failure: null });
    onChange?.();
  };
  const paste = usePaste(field, draft, capabilities, text, change, saving);
  const blocked =
    (!text.trim() && !hasComment(excerpts) && files.length === 0) ||
    files.some((chip) => chip.state !== "ready");
  useLayoutEffect(() => {
    const element = field.current!;
    element.focus();
    element.setSelectionRange(element.value.length, element.value.length);
  }, []);
  useLayoutEffect(() => {
    const element = field.current!;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [text]);
  const save = () => {
    if (saving || blocked) return;
    setSaving(true);
    void onSave().then(() => setSaving(false));
  };
  return (
    <li data-entry={entry.id} className="flex shrink-0 flex-col gap-1 py-1 text-small">
      {conflict && (
        <div role="alert" className="max-h-28 overflow-y-auto wrap-anywhere">
          <p className="text-muted">Updated message in the queue</p>
          <p className="whitespace-pre-wrap">
            <Revealed text={conflict.text} />
          </p>
          {conflict.attachments?.map((file) => (
            <p key={file.id}>
              Attachment · <Revealed text={file.name} />
            </p>
          ))}
        </div>
      )}
      <textarea
        ref={field}
        maxLength={maxMessageLength * 2}
        aria-label="Edit the waiting message"
        rows={1}
        value={text}
        readOnly={saving}
        onChange={(event) => change(event.target.value)}
        onKeyDownCapture={paste.keyDown}
        onKeyUp={paste.keyUp}
        onPaste={paste.paste}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            if (!saving) onCancel();
          } else
            submitOnReturn(event, startsLine, () => {
              if (!conflict) save();
            });
        }}
        className="max-h-40 w-full resize-none overflow-y-auto rounded-row bg-fill px-2 py-1 text-primary outline-none"
      />
      {failure && <span role="alert">{failure}</span>}
      <AttachmentChips
        chips={files}
        disabled={saving}
        putIn={paste.putIn}
        retry={paste.retry}
        remove={(chip) => draft.remove(chip)}
      />
      <div className="flex justify-end gap-1">
        <Button variant="quiet" size="small" disabled={saving} onClick={onCancel}>
          Cancel
        </Button>
        <Button size="small" disabled={saving || blocked} onClick={save}>
          {conflict ? "Replace" : "Save"}
        </Button>
      </div>
    </li>
  );
}
