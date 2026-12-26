import { maxTitleLength } from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { useSource, type SessionSource } from "./data";

const conflicts = new WeakMap<SessionSource, Map<string, string>>();

/** Enter or leaving the field saves, Escape cancels. */
export function TitleField({
  title,
  id,
  onSave,
  onClose,
}: {
  title: string;
  id: string;
  /** Resolves to false to keep the typed title after a conflict. */
  onSave: (text: string, expected: string) => Promise<boolean>;
  onClose: (left: boolean) => void;
}) {
  const source = useSource();
  const draft = conflicts.get(source)?.get(id);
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
    if (!save) {
      conflicts.get(source)?.delete(id);
      return onClose(left);
    }
    const input = field.current!;
    input.readOnly = true;
    void onSave(input.value, original).then((close) => {
      if (close) conflicts.get(source)?.delete(id);
      else {
        const drafts = conflicts.get(source) ?? new Map<string, string>();
        drafts.set(id, input.value);
        conflicts.set(source, drafts);
      }
      if (!input.isConnected) return;
      if (close || left) onClose(left);
      else {
        input.readOnly = false;
        done.current = false;
      }
    });
  };
  return (
    <input
      ref={field}
      aria-label="Session title"
      defaultValue={draft ?? original}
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
