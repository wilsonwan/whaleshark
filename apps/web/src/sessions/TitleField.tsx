import { maxTitleLength } from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState } from "react";

/** Enter or leaving the field saves, Escape cancels. */
export function TitleField({
  title,
  onSave,
  onCancel,
}: {
  title: string;
  /** `left` says that the person went elsewhere instead of pressing Enter. */
  onSave: (text: string, expected: string, left: boolean) => void;
  onCancel: () => void;
}) {
  const [original] = useState(title);
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (save: boolean, left = false) => {
    if (done.current) return;
    done.current = true;
    if (save) onSave(field.current?.value ?? "", original, left);
    else onCancel();
  };
  return (
    <input
      ref={field}
      aria-label="Session title"
      defaultValue={original}
      onInput={({ currentTarget: input }) => {
        const { value, selectionStart } = input;
        if (value.length <= maxTitleLength) return;
        const caret = selectionStart ?? value.length;
        const prefix = value.slice(0, caret).trimStart();
        const suffix = value.slice(caret).trimEnd();
        let remaining = maxTitleLength - Array.from(suffix).length;
        let end = caret - prefix.length;
        for (const character of prefix) {
          if (remaining <= 0) break;
          end += character.length;
          remaining--;
        }
        if (end < caret) input.setRangeText("", end, caret, "end");
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") event.stopPropagation();
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => finish(true, true)}
      className="-my-px h-5 min-w-0 flex-1 rounded-mark border border-line-strong bg-control px-1 text-ui font-medium text-primary outline-none"
    />
  );
}
