import { maxTitleLength } from "@whaleshark/protocol";
import { useLayoutEffect, useRef } from "react";

/** Enter or leaving the field saves, Escape cancels. */
export function TitleField({
  title,
  onSave,
  onCancel,
}: {
  title: string;
  /** `left` says that the person went elsewhere instead of pressing Enter. */
  onSave: (text: string, left: boolean) => void;
  onCancel: () => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const done = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const finish = (save: boolean, left = false) => {
    if (done.current) return;
    done.current = true;
    if (save) onSave(field.current?.value ?? "", left);
    else onCancel();
  };
  return (
    <input
      ref={field}
      aria-label="Session title"
      defaultValue={title}
      maxLength={maxTitleLength}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          finish(false);
        }
      }}
      onBlur={() => finish(true, true)}
      className="-my-px h-5 min-w-0 flex-1 rounded-mark border border-line-strong bg-control px-1 text-ui font-medium text-primary outline-none"
    />
  );
}
