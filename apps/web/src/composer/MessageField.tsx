import { Button as BaseButton } from "@base-ui/react/button";
import { matchKey, maxMessageLength, type GitTarget } from "@whaleshark/protocol";
import { ArrowUp, BookMarked, Clock, Paperclip, Plus, Quote, Square, X } from "lucide-react";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { useSource, useSourceState, type AgentCapabilities } from "../sessions";
import { IconButton } from "../ui/IconButton";
import { KeyHint } from "../ui/KeyHint";
import { Tooltip } from "../ui/Tooltip";
import { Revealed } from "../ui/Revealed";
import { AttachmentChips } from "./AttachmentChips";
import { KeyDialog, type PastedKey } from "./KeyDialog";
import { addFiles } from "./attachments";
import { ongoingSound, useUnheard } from "../dictation";
import { activeRecording, hearsMicrophone } from "./dictate";
import type { Draft } from "./drafts";
import { LiveWords, useLiveWords } from "./LiveWords";
import { useSuggestions } from "./Suggestions";
import { registerComposer } from "./focus";
import { SavedPrompts } from "./SavedPrompts";
import { Menu, MenuItem } from "../ui/Menu";
import { useAppearance } from "../theme";
import { cx } from "../ui/classes";

export const composerColumn = "conversation-column mx-auto w-full shrink-0 px-[16px]";

const typeLook = "py-1 text-prose";

export type SendLabel = "Send" | "Send now" | "Send when done";

export function SendButton({
  onClick,
  disabled,
  finishing,
  reason,
  label = "Send",
}: {
  onClick: () => void;
  disabled?: boolean;
  finishing?: boolean;
  reason?: string;
  label?: SendLabel;
}) {
  return (
    <Tooltip
      content={
        reason ?? (
          <span className="flex flex-col gap-1">
            <span className="flex items-center justify-between gap-2">
              {label}
              <KeyHint>Enter</KeyHint>
            </span>
            {label === "Send now" && (
              <span className="flex items-center justify-between gap-2">
                Send when done
                <KeyHint>Alt+Enter</KeyHint>
              </span>
            )}
          </span>
        )
      }
    >
      <BaseButton
        aria-label={finishing ? "Finishing dictation…" : label}
        aria-busy={finishing}
        onClick={onClick}
        disabled={disabled || !!reason || finishing}
        aria-description={reason}
        focusableWhenDisabled={!!reason}
        className={cx(
          "flex size-8 shrink-0 items-center justify-center rounded-full transition-colors data-disabled:cursor-default [&_svg]:size-4 [&_svg]:stroke-[2]",
          (disabled || reason) && !finishing
            ? "bg-control text-subtle"
            : "bg-accent text-accent-fg not-data-disabled:hover:bg-accent-hover data-disabled:opacity-45",
        )}
      >
        {finishing ? <Clock aria-hidden /> : <ArrowUp aria-hidden />}
      </BaseButton>
    </Tooltip>
  );
}

/** Takes the place of the send button while there is something to stop and nothing to send. */
export function StopButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <Tooltip content={label}>
      <BaseButton
        aria-label={label}
        onClick={onClick}
        className="flex size-8 shrink-0 items-center justify-center rounded-full bg-primary text-(--bg-sheet) transition-opacity hover:opacity-85"
      >
        <Square aria-hidden className="size-3 fill-current" />
      </BaseButton>
    </Tooltip>
  );
}

export function MessageField({
  agent,
  focusKey,
  draft,
  capabilities,
  target,
  value,
  onChange,
  onSend,
  onAltArrowUp,
  placeholder,
  prediction,
  menu,
  menuKeepsFocus,
  action,
  readOnly,
  offline,
  fieldRef,
}: {
  agent?: string;
  focusKey: string;
  draft: Draft;
  capabilities: AgentCapabilities;
  target: GitTarget | null;
  value: string;
  onChange: (next: string) => void;
  /** Called for Enter, or for Alt+Enter with `queue`. Not called for a key held down. */
  onSend: (queue: boolean) => void;
  /** Called for Alt+Up. Returns whether it used the key. */
  onAltArrowUp?: () => boolean;
  placeholder: string;
  /** A suggested message, shown while the field is empty, that Tab or Right arrow puts in it. */
  prediction?: { text: string; accept: () => void; dismiss: () => void };
  /** More items for the menu behind the plus. */
  menu?: ReactNode;
  /** Whether the plus takes the focus back when its menu closes. It does by default. */
  menuKeepsFocus?: () => boolean;
  /** What the right end of the row below the text holds. */
  action: ReactNode;
  readOnly?: boolean;
  /** Why nothing can go to the server now. Text can still be written. */
  offline?: string;
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
}) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  const field = fieldRef ?? own;
  const source = useSource();
  const { chips, taking, failure, insertion, quote, dictation } = draft.read();
  const preview = activeRecording(draft)?.preview;
  const hears = hearsMicrophone(dictation);
  const unheard = useUnheard(ongoingSound, hears);
  const restore = useRef<typeof insertion>(undefined);
  const chooser = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const suggestions = useSuggestions(
    field,
    value,
    onChange,
    readOnly || offline ? null : target,
    target?.session && capabilities.commands ? agent : undefined,
  );
  const predicted = prediction && value === "" && !readOnly ? prediction : undefined;
  const canAttach = capabilities.images || capabilities.files;
  const [prompts, setPrompts] = useState(false);
  const sessions = useSourceState()?.sessions;
  const project =
    target?.project ?? sessions?.find((session) => session.id === target?.session)?.project;
  const [pastedKey, setPastedKey] = useState<
    (PastedKey & { text: string; start: number; end: number }) | null
  >(null);
  const caret = useRef<number | undefined>(undefined);
  const insertPasted = (text: string) => {
    if (!pastedKey) return;
    const { start, end } = pastedKey;
    setPastedKey(null);
    caret.current = start + text.length;
    onChange(value.slice(0, start) + text + value.slice(end));
  };
  const add = (files: FileList | null) => {
    if (!files?.length || readOnly || taking !== null) return;
    const error = offline
      ? `${offline}. Attach files when it is.`
      : addFiles(source, draft, files, capabilities);
    draft.update({ failure: error || null });
    field.current?.focus();
  };
  const ref = useCallback(
    (element: HTMLTextAreaElement | null) => {
      field.current = element;
      registerComposer(focusKey, element);
    },
    [field, focusKey],
  );

  const appearance = useAppearance();
  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
  }, [field, appearance]);

  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${element.scrollHeight}px`;
    const undone = restore.current;
    if (undone) {
      restore.current = undefined;
      element.setSelectionRange(undone.start, undone.end);
      element.scrollTop = undone.scroll;
    } else if (insertion) {
      element.setSelectionRange(insertion.caret, insertion.caret);
      element.scrollTop = insertion.scroll;
    }
  }, [field, value, preview, insertion]);

  const words = useLiveWords(field, { text: value, insertion, dictation });

  useLayoutEffect(() => {
    const at = caret.current;
    if (at === undefined) return;
    caret.current = undefined;
    field.current?.setSelectionRange(at, at);
  }, [field, value]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // While an input method composes text, its keys belong to it.
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    if (
      insertion &&
      !readOnly &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "z"
    ) {
      event.preventDefault();
      restore.current = insertion;
      draft.update({ text: insertion.original, spans: insertion.originalSpans, failure: null });
      return;
    }
    if (
      predicted &&
      !suggestions.open &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey &&
      !event.shiftKey
    ) {
      if (event.key === "Tab" || event.key === "ArrowRight") {
        event.preventDefault();
        predicted.accept();
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        predicted.dismiss();
        return;
      }
    }
    if (suggestions.keyDown(event)) return;
    if (
      event.key === "ArrowUp" &&
      event.altKey &&
      !event.shiftKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      if (!event.repeat && onAltArrowUp?.()) event.preventDefault();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    if (!event.repeat) onSend(event.altKey);
  };

  return (
    <div className="flex flex-col gap-1.5">
      {suggestions.list}
      <div
        className={`focus-within:composer-surface @container flex flex-col gap-1 rounded-sheet border bg-fill p-1.5 ${dragging || hears ? "border-accent" : "border-line-strong focus-within:border-accent"}`}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setDragging(canAttach && !readOnly);
        }}
        onDragLeave={(event) => {
          if (!(
            event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
          ))
            setDragging(false);
        }}
        onDrop={(event) => {
          setDragging(false);
          if (!event.dataTransfer.files.length) return;
          event.preventDefault();
          add(event.dataTransfer.files);
        }}
      >
        {dragging && <span className="px-2 text-small text-accent">Drop to attach</span>}
        {quote && (
          <div
            className="flex min-w-0 items-start gap-2 rounded-card bg-fill px-2 py-1 text-small text-muted"
            role="group"
            aria-label="Quoted message"
          >
            <Quote aria-hidden className="mt-1.5 size-3.5 shrink-0" />
            <blockquote className="max-h-24 min-w-0 flex-1 overflow-auto py-1 wrap-anywhere whitespace-pre-wrap select-text">
              <Revealed text={quote} controls />
            </blockquote>
            <IconButton
              label="Remove quote"
              icon={<X />}
              onClick={() => {
                draft.update({ quote: undefined, failure: null });
                field.current?.focus();
              }}
            />
          </div>
        )}
        <AttachmentChips
          chips={chips}
          disabled={readOnly}
          remove={(chip) => {
            draft.remove(chip);
            draft.update({ failure: null });
            field.current?.focus();
          }}
        />
        <div className="relative flex min-w-0 px-2 pt-1">
          <textarea
            ref={ref}
            aria-label="Message"
            placeholder={predicted ? "" : placeholder}
            aria-description={
              predicted ? `Suggested: ${predicted.text}. Tab puts it here.` : undefined
            }
            rows={1}
            value={words.value}
            onScroll={words.onScroll}
            readOnly={readOnly}
            maxLength={maxMessageLength * 2}
            {...suggestions.props}
            onPaste={(event) => {
              if (event.clipboardData.files.length) {
                event.preventDefault();
                add(event.clipboardData.files);
                return;
              }
              const text = event.clipboardData.getData("text/plain");
              const match = matchKey(text);
              if (!match || project === undefined || readOnly) return;
              event.preventDefault();
              const element = event.currentTarget;
              setPastedKey({
                match,
                project,
                text,
                start: element.selectionStart,
                end: element.selectionEnd,
              });
            }}
            onKeyDown={onKeyDown}
            className={`max-h-[calc(12*var(--text-prose)*var(--text-prose--line-height)+var(--spacing)*2)] min-w-0 flex-1 resize-none overflow-y-auto bg-transparent outline-none placeholder:text-subtle ${typeLook} ${words.live ? "text-transparent" : "text-primary"}`}
          />
          {words.live && (
            <LiveWords
              live={words.live}
              mirror={words.mirror}
              className={`mx-2 mt-1 ${typeLook}`}
            />
          )}
          {predicted && (
            <div
              data-testid="prediction"
              className="pointer-events-none absolute inset-x-2 top-1 flex items-center gap-2 py-1 text-prose text-subtle"
            >
              <span className="min-w-0 truncate">
                <Revealed text={predicted.text} />
              </span>
              <BaseButton
                aria-label="Use the suggestion"
                className="pointer-events-auto flex shrink-0 cursor-pointer items-center"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => {
                  predicted.accept();
                  field.current?.focus();
                }}
              >
                <KeyHint>Tab</KeyHint>
              </BaseButton>
            </div>
          )}
        </div>
        {unheard && (
          <p aria-hidden className="px-2 text-small text-muted @xl:hidden">
            {unheard}
          </p>
        )}
        <div className="flex min-w-0 items-center gap-1">
          {canAttach && (
            <input
              hidden
              ref={chooser}
              aria-label="Choose files or images"
              type="file"
              multiple
              disabled={readOnly}
              onChange={(event) => {
                add(event.currentTarget.files);
                event.currentTarget.value = "";
              }}
            />
          )}
          <Menu
            finalFocus={menuKeepsFocus}
            trigger={
              <IconButton
                label={canAttach ? "Add files, images or a saved prompt" : "Add a saved prompt"}
                icon={<Plus />}
                disabled={readOnly}
              />
            }
          >
            {canAttach && (
              <MenuItem
                icon={<Paperclip />}
                disabled={taking !== null || !!offline}
                onClick={() => chooser.current?.click()}
              >
                Attach files or images
              </MenuItem>
            )}
            <MenuItem icon={<BookMarked />} onClick={() => setPrompts(true)}>
              Saved prompts
            </MenuItem>
            {menu}
          </Menu>
          <SavedPrompts open={prompts} onOpenChange={setPrompts} />
          <KeyDialog
            pasted={pastedKey}
            pasteAsIs={() => insertPasted(pastedKey?.text ?? "")}
            stored={(name) => insertPasted("$" + name)}
            cancel={() => setPastedKey(null)}
          />
          {unheard && (
            <span
              aria-hidden
              className="hidden min-w-64 flex-1 truncate px-1 text-small text-muted @xl:block"
            >
              {unheard}
            </span>
          )}
          <div className="ml-auto flex min-w-0 items-center gap-1">{action}</div>
        </div>
      </div>
      <div aria-live="polite" className="sr-only">
        {unheard}
      </div>
      <div aria-live="polite" aria-relevant="additions" className="sr-only">
        {chips.map(
          (chip) =>
            chip.state !== "uploading" &&
            chip.announcement !== undefined && (
              <span key={chip.announcement}>
                <Revealed text={chip.state === "ready" ? "Attachment ready" : chip.message} />
              </span>
            ),
        )}
      </div>
      <div aria-live="polite" className="empty:hidden">
        {failure ? (
          <p className="px-3 text-small text-error wrap-anywhere">
            <Revealed text={failure} />
          </p>
        ) : null}
      </div>
    </div>
  );
}
