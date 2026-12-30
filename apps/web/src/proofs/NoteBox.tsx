import { Trash2 } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { activeRecording, DictatedField } from "../composer";
import { IconButton } from "../ui/IconButton";
import type { Note, Review } from "./reviews";

const question = "What should be different here?";
const ignore = () => {};

/** Where the person writes or says a note. */
export function NoteBox({
  note,
  review,
  session,
  disabled,
}: {
  note: Note;
  review: Review;
  session: string;
  disabled: boolean;
}) {
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    box.current?.querySelector("textarea")?.focus({ preventScroll: true });
  }, []);
  return (
    <div
      ref={box}
      className="flex items-end gap-1"
      onKeyDown={(event) => {
        if (
          event.key !== "Escape" ||
          event.nativeEvent.isComposing ||
          event.keyCode === 229 ||
          activeRecording(note.words)
        )
          return;
        event.stopPropagation();
        review.choose(undefined);
      }}
    >
      <div className="min-w-0 flex-1">
        <DictatedField
          note
          draft={note.words}
          session={session}
          label={question}
          placeholder={question}
          disabled={disabled && !activeRecording(note.words)}
          onEnter={() => review.choose(undefined)}
          onOpen={ignore}
        />
      </div>
      <IconButton
        label="Remove the note"
        icon={<Trash2 />}
        disabled={disabled}
        onClick={() => review.remove(note)}
      />
    </div>
  );
}
