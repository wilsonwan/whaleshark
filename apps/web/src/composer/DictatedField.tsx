import { useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent } from "react";
import { useConversationSession } from "../conversation";
import { registerDictation, useDictationSource, useSessionSpeechTarget } from "../dictation";
import { useSource } from "../sessions";
import { cx, disabledLook, fieldLook } from "../ui/classes";
import { activeRecording, dictate } from "./dictate";
import { DictationBar } from "./DictationBar";
import type { Draft } from "./drafts";
import { MicrophoneButton } from "./MicrophoneButton";
import { useBox } from "./ongoing";
import { stopRecording, useEscapeToCancel } from "./recording";

/**
  A field for a short text, with the message box's microphone in it. While the focus is in it,
  the shortcut for dictation writes here.
*/
export function DictatedField({
  draft,
  session,
  label,
  describedBy,
  placeholder,
  disabled,
  onEnter,
  onOpen,
}: {
  draft: Draft;
  session: string;
  label: string;
  describedBy?: string;
  placeholder: string;
  disabled: boolean;
  onEnter: () => void;
  /** Brings the field into view when it is folded away. */
  onOpen: () => void;
}) {
  const { text, dictation, insertion } = useSyncExternalStore(draft.subscribe, draft.read);
  const field = useRef<HTMLTextAreaElement>(null);
  const [focused, setFocused] = useState(false);
  const source = useSource();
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

  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <div
        className={cx(
          "flex min-w-0 items-end gap-1 pr-0.5 outline-accent has-[textarea:focus-visible]:outline-2",
          fieldLook,
        )}
        onFocus={() => setFocused(true)}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
        }}
      >
        <textarea
          ref={field}
          rows={1}
          aria-label={label}
          aria-describedby={describedBy}
          placeholder={placeholder}
          value={text}
          disabled={disabled}
          readOnly={!!activeRecording(draft)}
          onChange={(event) => draft.update({ text: event.target.value })}
          onKeyDown={(event: KeyboardEvent<HTMLTextAreaElement>) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            event.preventDefault();
            if (!event.repeat) onEnter();
          }}
          className={cx(
            "field-sizing-content max-h-40 min-w-0 flex-1 resize-none bg-transparent px-3 py-1.75 text-ui outline-none",
            disabledLook,
          )}
        />
        <MicrophoneButton
          bar={dictation}
          disabled={deaf}
          onPress={() => (listening() ? stopRecording(draft, "finish") : start())}
        />
      </div>
      <DictationBar bar={dictation} dismiss={() => draft.update({ dictation: undefined })} />
    </div>
  );
}
