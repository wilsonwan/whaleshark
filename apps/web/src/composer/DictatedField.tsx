import { submitOnReturn, useReturnStartsLine } from "./return-key";
import { useLayoutEffect, useRef, useState, useSyncExternalStore, type RefObject } from "react";
import { useConversationSession } from "../conversation";
import {
  ongoingSound,
  registerDictation,
  useDictationSource,
  useSessionSpeechTarget,
  useUnheard,
} from "../dictation";
import { Paperclip } from "lucide-react";
import { AttachmentChips } from "./AttachmentChips";
import { addFiles } from "./attachments";
import { IconButton } from "../ui/IconButton";
import { type AgentCapabilities, useSource } from "../sessions";
import { cx, disabledLook, fieldLook } from "../ui/classes";
import { dictate, hearsMicrophone } from "./dictate";
import { DictationBar } from "./DictationBar";
import type { Draft } from "./drafts";
import { DictationControls, DictationLevel } from "./DictationControls";
import { takesFiles } from "./drop-sign";
import { isComposing, useBox } from "./ongoing";
import { stopRecording, useEscapeToCancel } from "./recording";

const typeLook = "px-3 py-1.75 text-ui";

/**
  A field for a short text, with the message box's microphone in it. While the focus is in it,
  the shortcut for dictation writes here.
*/
export function DictatedField({
  draft,
  capabilities,
  session,
  label,
  describedBy,
  placeholder,
  disabled,
  note,
  fieldRef,
  rows = 1,
  onEscape,
  onEnter,
  onOpen,
}: {
  draft: Draft;
  capabilities?: AgentCapabilities | undefined;
  session: string;
  label: string;
  describedBy?: string;
  placeholder: string;
  disabled: boolean;
  note?: boolean;
  fieldRef?: RefObject<HTMLTextAreaElement | null>;
  rows?: number;
  onEscape?: () => void;
  onEnter: () => void;
  /** Brings the field into view when it is folded away. */
  onOpen?: () => void;
}) {
  const startsLine = useReturnStartsLine();
  const state = useSyncExternalStore(draft.subscribe, draft.read);
  const { dictation, insertion } = state;
  const hears = hearsMicrophone(dictation);
  const unheard = useUnheard(ongoingSound, hears);
  const local = useRef<HTMLTextAreaElement>(null);
  const field = fieldRef ?? local;
  const [focused, setFocused] = useState(false);
  const source = useSource();
  const chooser = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const canAttach = capabilities?.images || capabilities?.files;
  const add = (files: FileList | null) => {
    if (!files?.length || disabled || !capabilities) return;
    const error = addFiles(source, draft, files, capabilities, undefined, undefined, true);
    draft.update({ failure: error || null });
    field.current?.focus();
  };
  const voice = useDictationSource();
  const speech = useSessionSpeechTarget();
  const conversing = useConversationSession() === session;
  const deaf = disabled || conversing;
  const listening = () => draft.read().dictation?.kind === "listening";
  const start = () => {
    if (deaf || !field.current) return;
    field.current.focus();
    dictate(draft, speech(), voice, source, session, field.current);
  };
  const latest = useRef(start);
  useLayoutEffect(() => {
    latest.current = start;
  });
  useLayoutEffect(() => {
    if (!focused) return;
    return registerDictation({
      rank: "focused",
      start: () => latest.current(),
      listening: () => draft.read().dictation?.kind === "listening",
      finish: () => stopRecording(draft, "finish"),
    });
  }, [draft, focused]);
  useEscapeToCancel(draft);
  const undo = useRef<typeof insertion>(undefined);
  useLayoutEffect(() => {
    const editor = field.current;
    const undone = undo.current;
    undo.current = undefined;
    if (!editor) return;
    if (undone) {
      editor.setSelectionRange(undone.start, undone.end);
      editor.scrollTop = undone.scroll;
    } else if (insertion) {
      editor.setSelectionRange(
        insertion.caret,
        insertion.selectionEnd ?? insertion.caret,
        insertion.direction,
      );
      editor.scrollTop = insertion.scroll;
    }
  }, [field, insertion]);
  useBox(draft, field, onOpen);

  return (
    <div
      {...(canAttach && { [takesFiles]: "" })}
      className="flex min-w-0 flex-col gap-1.5"
      onDragOver={(event) => {
        if (!canAttach || !event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        setDragging(!disabled);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(event) => {
        setDragging(false);
        if (event.defaultPrevented || !canAttach || !event.dataTransfer.files.length) return;
        event.preventDefault();
        add(event.dataTransfer.files);
      }}
    >
      {dragging && <span className="px-2 text-small text-accent">Drop to attach</span>}
      <AttachmentChips
        chips={state.chips}
        disabled={disabled}
        remove={(chip) => {
          draft.remove(chip);
          draft.update({ failure: null });
          field.current?.focus();
        }}
      />
      {state.failure && (
        <p role="alert" className="px-3 text-small text-error wrap-anywhere">
          {state.failure}
        </p>
      )}
      <DictationLevel bar={dictation} />
      <div
        className={cx(
          "flex min-w-0 items-end gap-1 pr-0.5 outline-accent has-[textarea:focus-visible]:outline-2",
          fieldLook,
          hears && "outline-2",
        )}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
      >
        <div className="relative flex min-w-0 flex-1">
          <textarea
            ref={field}
            rows={rows}
            aria-label={label}
            aria-describedby={describedBy}
            placeholder={placeholder}
            value={state.text}
            onPaste={(event) => {
              if (!canAttach || !event.clipboardData.files.length) return;
              event.preventDefault();
              add(event.clipboardData.files);
            }}
            disabled={disabled}
            onChange={(event) => draft.update({ text: event.target.value })}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229 || isComposing(draft))
                return;
              if (onEscape && event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                onEscape();
                return;
              }
              if (note && event.altKey) return;
              if (
                insertion &&
                insertion.original !== state.text &&
                !event.shiftKey &&
                (event.ctrlKey || event.metaKey) &&
                event.key.toLowerCase() === "z"
              ) {
                event.preventDefault();
                undo.current = insertion;
                draft.update({ text: insertion.original, spans: insertion.originalSpans });
                return;
              }
              submitOnReturn(event, !note && startsLine, onEnter);
            }}
            className={cx(
              "field-sizing-content max-h-40 min-w-0 flex-1 resize-none bg-transparent outline-none",
              typeLook,
              disabledLook,
            )}
          />
        </div>
        <div className="flex shrink-0 items-center gap-1">
          {canAttach && (
            <>
              <input
                hidden
                ref={chooser}
                aria-label="Choose files or images"
                type="file"
                multiple
                disabled={disabled}
                onChange={(event) => {
                  add(event.currentTarget.files);
                  event.currentTarget.value = "";
                }}
              />
              <IconButton
                label="Attach files or images"
                icon={<Paperclip />}
                disabled={disabled}
                onClick={() => chooser.current?.click()}
              />
            </>
          )}
          <DictationControls
            bar={dictation}
            disabled={deaf}
            onPress={() => (listening() ? stopRecording(draft, "finish") : start())}
          />
        </div>
      </div>
      {unheard && (
        <p role="status" className="px-3 text-small text-muted">
          {unheard}
        </p>
      )}
      <DictationBar draft={draft} bar={dictation} />
    </div>
  );
}
