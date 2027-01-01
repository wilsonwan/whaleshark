import { usePaste } from "./paste";
import { submitOnReturn, useReturnStartsLine } from "./return-key";
import { Button as BaseButton } from "@base-ui/react/button";
import { maxMessageLength, skillsFeature, type GitTarget } from "@whaleshark/protocol";
import {
  LockKeyhole,
  Archive,
  Clock,
  AtSign,
  BookBookmark,
  Paperclip,
  Plus,
  WandSparkles,
  X,
} from "lucide-react";
import {
  useCallback,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import {
  hasFeature,
  ready,
  useConnection,
  useSource,
  useFromSource,
  type AgentCapabilities,
} from "../sessions";
import { IconButton } from "../ui/IconButton";
import { KeyHint } from "../ui/KeyHint";
import { Revealed } from "../ui/Revealed";
import { AttachmentChips } from "./AttachmentChips";
import { useSecretReview } from "./KeyDialog";
import { needsLockSpace } from "./message-secrets";
import { retryRecording } from "./recording";
import { addFiles } from "./attachments";
import { busyReason } from "./busy";
import { ongoingSound, useUnheard } from "../dictation";
import { hearsMicrophone, micBusy } from "./dictate";
import { archivedText, type Chip, type Draft } from "./drafts";
import { HasDropSignAround } from "./drop-sign";
import { ExcerptChips } from "./ExcerptChips";
import { DictationLevel } from "./DictationControls";
import { isComposing } from "./ongoing";
import { NamedWords } from "./NamedWords";
import { type FolderPlace, useNamedFolder } from "./named-folder";
import { useSuggestions } from "./Suggestions";
import type { ThreadsToName } from "./thread-offers";
import { registerComposer } from "./focus";
import { KeptMessages } from "./KeptMessages";
import { SavedPrompts } from "./SavedPrompts";
import { Menu, MenuItem } from "../ui/Menu";
import { useAppearance } from "../theme";

export const composerColumn = "conversation-column mx-auto w-full shrink-0 px-[16px]";

const typeLook = "py-1 text-prose";

function fitMessage(element: HTMLTextAreaElement) {
  element.style.height = "auto";
  element.style.height = `${element.scrollHeight}px`;
}

export function MessageField({
  agent,
  offerName,
  offerModel,
  withoutFolder,
  focusKey,
  draft,
  capabilities,
  target,
  value,
  secretWarning,
  onChange,
  onSend,
  onAltArrowUp,
  onArrow,
  folderPlace,
  name = "Message",
  placeholder,
  prediction,
  action,
  readOnly,
  offline,
  fieldRef,
  threads,
  addsAlso,
}: {
  agent?: string;
  offerName?: string;
  offerModel?: string | null;
  withoutFolder?: boolean;
  focusKey: string;
  draft: Draft;
  capabilities: AgentCapabilities;
  target: GitTarget | null;
  value: string;
  secretWarning?: string;
  onChange: (next: string, chips?: readonly Chip[], start?: number, command?: string) => void;
  /** Called for the send shortcut, or for Alt+Enter with `alt`. Not called for a key held down. */
  onSend: (alt: boolean) => void;
  /** Called for Alt+Up. Returns whether it used the key. */
  onAltArrowUp?: () => boolean;
  /** Called for a key that no list and no input method takes. Returns whether it used the key. */
  onArrow?: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
  /** Where the folders are that the message can name. */
  folderPlace: FolderPlace;
  name?: string | undefined;
  placeholder: string;
  /** A suggested message, shown while the field is empty, that Tab or Right arrow puts in it. */
  prediction?: { text: string; accept: () => void; dismiss: () => void };
  /** What the right end of the row below the text holds. */
  action: ReactNode;
  readOnly?: boolean;
  /** Why nothing can go to the server now. Text can still be written. */
  offline?: string;
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
  /** The threads that the message can name, in the chat of a project. */
  threads?: ThreadsToName | undefined;
  /** More entries of the plus menu, after those for files. */
  addsAlso?: ReactNode;
}) {
  const own = useRef<HTMLTextAreaElement | null>(null);
  const field = fieldRef ?? own;
  const source = useSource();
  const state = draft.read();
  const { chips, taking, failure, note, insertion, excerpts, dictation, kept, replaces } = state;
  const warning =
    secretWarning ??
    (state.uncertainRemoval
      ? [failure, "Check the queue before resending."].filter(Boolean).join(" ")
      : failure);
  const paste = usePaste(
    field,
    draft,
    capabilities,
    value,
    onChange,
    !!readOnly || taking !== null,
  );
  const hears = hearsMicrophone(dictation);
  const unheard = useUnheard(ongoingSound, hears);
  const restore = useRef<typeof insertion>(undefined);
  const chooser = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const hasSignAround = useContext(HasDropSignAround);
  const connection = useConnection();
  const lists = hasFeature(connection, skillsFeature);
  const startsLine = useReturnStartsLine();
  const skilled =
    !!agent &&
    (lists ||
      ((!!target?.session || hasFeature(connection, "acp-offers")) && capabilities.commands));
  const defaults =
    !!withoutFolder && !!agent?.startsWith("acp") && hasFeature(connection, "acp-offers");
  const project = useFromSource((state) => {
    const id =
      target?.project ?? state?.sessions.find((session) => session.id === target?.session)?.project;
    return state?.projects.find((row) => row.id === id)?.withoutFolder ? undefined : id;
  });
  const caret = useRef<number | undefined>(undefined);
  const review = useSecretReview(draft, value, project, (start, end, text) => {
    const inserted = (needsLockSpace(value, start, text) ? " " : "") + text;
    caret.current = start + inserted.length;
    const after = value.slice(end);
    const gap = needsLockSpace(inserted, inserted.length, after) ? " " : "";
    onChange(value.slice(0, start) + inserted + gap + after, undefined, start);
  });
  const suggestions = useSuggestions(
    field,
    draft,
    value,
    paste.input,
    readOnly || offline ? null : target,
    agent,
    capabilities.commands,
    capabilities.files,
    skilled,
    threads,
    readOnly
      ? undefined
      : (start, end) => {
          onChange(value.slice(0, start) + value.slice(end), undefined, start);
          review.open(start, start);
        },
    offerName,
    offerModel,
    defaults && !readOnly && !offline,
  );
  const predicted = prediction && value === "" && !readOnly ? prediction : undefined;
  const canAttach = capabilities.images || capabilities.files;
  const [keptOpen, setKeptOpen] = useState(false);
  const offersLater =
    !draft.secrets.busy &&
    !draft.secrets.values.length &&
    target?.session &&
    !taking &&
    !replaces &&
    !micBusy(dictation);
  const [prompts, setPrompts] = useState(false);
  /** Whether the menu closes to go on writing in the box. */
  const writes = useRef(false);
  const write = (sign: "@" | "/") => {
    writes.current = true;
    suggestions.start(sign);
  };
  const folders = useNamedFolder(field, {
    draft,
    value,
    onChange,
    caret,
    place: folderPlace,
    readOnly: !!readOnly,
    offline,
    closeList: suggestions.close,
  });
  const putIn = (text: string) => {
    const element = field.current!;
    const before = value.slice(0, element.selectionStart);
    const after = value.slice(element.selectionEnd);
    const start = before + (/\S$/u.test(before) ? "\n" : "") + text;
    caret.current = start.length;
    onChange(start + (/^\S/u.test(after) ? "\n" : "") + after, undefined, element.selectionStart);
  };
  const add = (files: FileList | null, verb?: Parameters<typeof busyReason>[2]) => {
    if (!files?.length) return;
    const busy = busyReason(draft, files.length, verb);
    if (busy) return draft.update({ failure: busy });
    if (readOnly) return;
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
    const resize = () => fitMessage(element);
    resize();
    if (typeof ResizeObserver !== "undefined") {
      let width = element.clientWidth;
      const observer = new ResizeObserver(() => {
        if (width === element.clientWidth) return;
        width = element.clientWidth;
        resize();
      });
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", resize);
    return () => window.removeEventListener("resize", resize);
  }, [field, appearance]);

  useLayoutEffect(() => {
    const element = field.current;
    if (!element) return;
    fitMessage(element);
    const undone = restore.current;
    if (undone) {
      restore.current = undefined;
      element.setSelectionRange(undone.start, undone.end);
      element.scrollTop = undone.scroll;
    } else if (insertion) {
      element.setSelectionRange(
        insertion.caret,
        insertion.selectionEnd ?? insertion.caret,
        insertion.direction,
      );
      element.scrollTop = insertion.scroll;
    }
  }, [field, value, insertion]);

  useLayoutEffect(() => {
    const at = caret.current;
    if (at === undefined) return;
    caret.current = undefined;
    field.current?.setSelectionRange(at, at);
  }, [field, value]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    // While an input method composes text, its keys belong to it.
    if (event.nativeEvent.isComposing || event.keyCode === 229 || isComposing(draft)) return;
    if (
      insertion &&
      insertion.original !== value &&
      !readOnly &&
      (event.ctrlKey || event.metaKey) &&
      !event.shiftKey &&
      event.key.toLowerCase() === "z"
    ) {
      event.preventDefault();
      restore.current = insertion;
      const command = insertion.originalCommand ? { command: insertion.originalCommand } : {};
      if (target?.project && !source.forMachine) {
        onChange(insertion.original);
        draft.update({ insertion: undefined, ...command });
        return;
      }
      const { recording } = insertion;
      const chips = draft.read().chips;
      draft.update({
        text: insertion.original,
        ...command,
        spans: insertion.originalSpans,
        failure: null,
        ...(recording && { chips: chips.toSpliced(recording.index, 0, recording.chip) }),
      });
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
    if (!suggestions.open && !readOnly && onArrow?.(event)) {
      suggestions.close();
      return;
    }
    submitOnReturn(
      event,
      startsLine,
      () => onSend(false),
      target && "session" in target ? () => onSend(true) : undefined,
    );
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div
        ref={folders.box}
        className={`focus-within:composer-surface @container flex max-h-[calc(var(--composer-height)-var(--spacing)*2)] flex-col gap-1 rounded-sheet border bg-fill p-1.5 ${dragging || hears ? "border-accent" : "border-line-strong focus-within:border-accent"}`}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes("Files")) return;
          event.preventDefault();
          setDragging(canAttach && !readOnly && !hasSignAround);
        }}
        onDragLeave={(event) => {
          if (!(
            event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget)
          ))
            setDragging(false);
        }}
        onDrop={(event) => {
          setDragging(false);
          if (event.defaultPrevented || !event.dataTransfer.files.length) return;
          event.preventDefault();
          add(event.dataTransfer.files);
        }}
      >
        {review.chips}
        {suggestions.list}
        {dragging && <span className="px-2 text-small text-accent">Drop to attach</span>}
        <ExcerptChips
          box={draft}
          session={focusKey}
          conversation={target?.session}
          excerpts={excerpts}
          disabled={readOnly}
          remove={(excerpt) => {
            draft.update({
              excerpts: excerpts.filter((other) => other !== excerpt),
              failure: null,
            });
            field.current?.focus();
          }}
        />
        <AttachmentChips
          chips={chips}
          retry={
            offline || !ready(connection)
              ? undefined
              : (chip) => (chip.paste ? paste.retry(chip) : retryRecording(source, draft, chip))
          }
          putIn={paste.putIn}
          disabled={readOnly}
          remove={(chip) => {
            draft.remove(chip);
            draft.update({ failure: null });
            field.current?.focus();
          }}
        />
        <DictationLevel bar={dictation} sendShowsWork />
        <div className="relative flex min-h-9 min-w-0 flex-col px-2 pt-1">
          {(suggestions.threads.length > 0 || value.includes("🔒")) && (
            <NamedWords
              field={field}
              text={value}
              threads={suggestions.threads}
              className={`mx-2 mt-1 ${typeLook}`}
            />
          )}
          <textarea
            ref={ref}
            aria-label={name}
            placeholder={predicted ? "" : placeholder}
            aria-description={
              predicted ? `Suggested: ${predicted.text}. Tab puts it here.` : undefined
            }
            rows={1}
            value={value}
            readOnly={readOnly || draft.secrets.busy}
            maxLength={maxMessageLength * 2}
            {...suggestions.props}
            onPaste={(event) => {
              if (draft.secrets.busy) {
                event.preventDefault();
                return;
              }
              if (paste.paste(event, review.open)) return;
              if (event.clipboardData.files.length) {
                event.preventDefault();
                add(event.clipboardData.files, "Paste");
                return;
              }
            }}
            onKeyDownCapture={paste.keyDown}
            onKeyUp={paste.keyUp}
            onKeyDown={onKeyDown}
            className={`relative max-h-[calc(12*var(--text-prose)*var(--text-prose--line-height)+var(--spacing)*2)] min-h-0 min-w-0 flex-auto resize-none overflow-y-auto bg-transparent text-primary outline-none placeholder:text-subtle ${typeLook}`}
          />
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
        <div className="flex min-w-0 items-center gap-1 @max-[21rem]:gap-0 @max-[21rem]:[--icon-button-size:1.5rem]">
          {canAttach && (
            <input
              hidden
              ref={chooser}
              aria-label="Choose files or images"
              type="file"
              multiple
              disabled={readOnly}
              onChange={(event) => {
                add(event.currentTarget.files, "Choose");
                event.currentTarget.value = "";
              }}
            />
          )}
          <Menu
            trigger={<IconButton label="Add to the message" icon={<Plus />} disabled={readOnly} />}
            finalFocus={() =>
              writes.current ? field.current! : !document.activeElement?.closest('[role="dialog"]')
            }
            onOpenChange={(open) => {
              if (open) writes.current = false;
            }}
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
            <MenuItem
              icon={<LockKeyhole />}
              disabled={draft.secrets.busy || !!taking}
              onClick={() => {
                const box = field.current;
                if (box) review.open(box.selectionStart, box.selectionEnd);
              }}
            >
              Add secret
            </MenuItem>
            {target && (
              <MenuItem icon={<AtSign />} disabled={!!offline} onClick={() => write("@")}>
                {threads ? "A thread or a file" : "A file from the folder"}
              </MenuItem>
            )}
            {folders.item}
            {addsAlso}
            {(target || defaults) && skilled && (
              <MenuItem icon={<WandSparkles />} disabled={!!offline} onClick={() => write("/")}>
                Skills
              </MenuItem>
            )}
            {offersLater && !!(value || chips.length || excerpts.length) && (
              <MenuItem
                icon={<Clock />}
                onClick={() => {
                  writes.current = true;
                  draft.exchange();
                }}
              >
                Keep for later
              </MenuItem>
            )}
            {offersLater && kept.length > 0 && (
              <MenuItem icon={<Archive />} onClick={() => setKeptOpen(true)}>
                Kept messages ({kept.length})
              </MenuItem>
            )}
            <MenuItem icon={<BookBookmark />} onClick={() => setPrompts(true)}>
              Saved prompts
            </MenuItem>
          </Menu>
          <KeptMessages
            key={target?.session}
            draft={draft}
            open={keptOpen}
            onOpenChange={setKeptOpen}
            box={field}
          />
          {folders.dialog}
          <SavedPrompts
            open={prompts}
            onOpenChange={setPrompts}
            text={value}
            onPick={putIn}
            box={field}
          />
          {review.dialog}
          {unheard && (
            <span
              aria-hidden
              className="hidden min-w-64 flex-1 truncate px-1 text-small text-muted @xl:block"
            >
              {unheard}
            </span>
          )}
          <div className="ml-auto flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1 @max-[21rem]:gap-0">
            {action}
          </div>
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
        {state.returnedOnArchive && failure !== archivedText && (
          <div className="flex items-center gap-2 px-3 text-small text-error">
            <p className="flex-1">{archivedText}</p>
            <IconButton
              label="Dismiss archive notice"
              icon={<X />}
              onClick={() => draft.update({ returnedOnArchive: undefined })}
            />
          </div>
        )}
        {warning ? (
          <p className="px-3 text-small text-error wrap-anywhere">
            <Revealed text={warning} />
          </p>
        ) : null}
        {draft.savingFailed && !draft.pasteOmitted && (
          <p className="px-3 text-small text-error">
            Draft changes are only in memory. Trying to save again.
          </p>
        )}
        {note && <p className="px-3 text-small text-muted">{note}</p>}
      </div>
    </div>
  );
}
