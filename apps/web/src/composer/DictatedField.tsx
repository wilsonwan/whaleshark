import { submitOnReturn, useReturnStartsLine } from "./return-key";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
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
import { activeRecording, dictate, hearsMicrophone } from "./dictate";
import { DictationBar } from "./DictationBar";
import type { Draft } from "./drafts";
import { DictationControls } from "./DictationControls";
import { takesFiles } from "./drop-sign";
import { LiveWords, useLiveWords } from "./LiveWords";
import { useBox } from "./ongoing";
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
  onEnter: () => void;
  /** Brings the field into view when it is folded away. */
  onOpen: () => void;
}) {
  const startsLine = useReturnStartsLine();
  const state = useSyncExternalStore(draft.subscribe, draft.read);
  const { dictation, insertion } = state;
  const hears = hearsMicrophone(dictation);
  const unheard = useUnheard(ongoingSound, hears);
  const field = useRef<HTMLTextAreaElement>(null);
  const [focused, setFocused] = useState(false);
  const source = useSource();
  const chooser = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const canAttach = capabilities?.images || capabilities?.files;
  const add = (files: FileList | null) => {
    if (!files?.length || disabled || !capabilities) return;
    draft.update({ failure: addFiles(source, draft, files, capabilities) || null });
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
  useBox(draft, field, onOpen);
  useEscapeToCancel(draft, focused);
  useLayoutEffect(() => {
    if (insertion) field.current?.setSelectionRange(insertion.caret, insertion.caret);
  }, [insertion]);
  const words = useLiveWords(field, state);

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
        <div className="relative flex min-w-24 flex-1">
          <textarea
            ref={field}
            rows={1}
            aria-label={label}
            aria-describedby={describedBy}
            placeholder={placeholder}
            value={words.value}
            onScroll={words.onScroll}
            onPaste={(event) => {
              if (!canAttach || !event.clipboardData.files.length) return;
              event.preventDefault();
              add(event.clipboardData.files);
            }}
            disabled={disabled}
            readOnly={!!activeRecording(draft)}
            onChange={(event) => draft.update({ text: event.target.value })}
            onKeyDown={(event) => submitOnReturn(event, !note && startsLine, onEnter)}
            className={cx(
              "field-sizing-content max-h-40 min-w-0 flex-1 resize-none bg-transparent outline-none",
              typeLook,
              words.live && "text-transparent",
              disabledLook,
            )}
          />
          {words.live && <LiveWords live={words.live} mirror={words.mirror} className={typeLook} />}
        </div>
        <div className="flex min-w-0 items-center gap-1">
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
