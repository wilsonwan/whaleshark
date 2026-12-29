import { maxTitleLength } from "@whaleshark/protocol";
import { useLayoutEffect, useRef, useState } from "react";
import { useSource, type SessionSource } from "./data";
import { newSessionTitle } from "./title";

const conflicts = new WeakMap<SessionSource, Map<string, string>>();

/** Enter saves, Escape cancels. Leaving the field saves unless a conflict needs confirmation. */
export function TitleField({
  title,
  id,
  label = "Session title",
  limit = maxTitleLength,
  onSave,
  onClose,
}: {
  title: string;
  id: string;
  label?: string;
  /** The most characters it takes. */
  limit?: number;
  /** Resolves to false to keep the typed title after a conflict. */
  onSave: (text: string, expected: string) => Promise<boolean>;
  onClose: (left: boolean) => void;
}) {
  const source = useSource();
  const draft = conflicts.get(source)?.get(id);
  const [original] = useState(title);
  const [conflicted, setConflicted] = useState(draft !== undefined);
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
    const result =
      left && conflicted
        ? Promise.resolve(false)
        : onSave(input.value, conflicted ? title : original);
    void result.then((close) => {
      if (close) conflicts.get(source)?.delete(id);
      else {
        const drafts = conflicts.get(source) ?? new Map<string, string>();
        drafts.set(id, input.value);
        conflicts.set(source, drafts);
      }
      if (!input.isConnected) return;
      if (close || left) onClose(left);
      else {
        setConflicted(true);
        input.readOnly = false;
        done.current = false;
      }
    });
  };
  return (
    <>
      <input
        ref={field}
        aria-label={label}
        defaultValue={draft ?? original}
        onInput={({ currentTarget: input }) => {
          const { value, selectionStart } = input;
          if (value.length <= limit) return;
          const caret = selectionStart ?? value.length;
          const prefix = value.slice(0, caret).trimStart();
          const suffix = value.slice(caret).trimEnd();
          let remaining = limit - Array.from(suffix).length;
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
      {conflicted && (
        <span
          role="status"
          title={title || newSessionTitle}
          className="ml-1 max-w-1/2 truncate text-small text-muted"
        >
          Now “{title || newSessionTitle}”
        </span>
      )}
    </>
  );
}
