import { useId, useLayoutEffect, useRef, useState } from "react";
import type { Outcome } from "../sessions";

/** Lets a name be changed in its place, with the focus back on the menu it began in. */
export function useRenaming() {
  const [renaming, setRenaming] = useState(false);
  const chosen = useRef(false);
  const actions = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useLayoutEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    actions.current?.focus();
  }, [renaming]);
  return {
    renaming,
    actions,
    startRename: () => {
      chosen.current = true;
      setRenaming(true);
    },
    setRenaming: (focusBack: boolean) => {
      refocus.current = focusBack;
      setRenaming(false);
    },
    menuFocus: {
      onOpenChange: (open: boolean) => {
        if (open) chosen.current = false;
      },
      finalFocus: () => !chosen.current,
    },
  };
}

export function NameField({
  name,
  rename,
  onDone,
}: {
  name: string;
  rename: (name: string) => Promise<Outcome<void>>;
  onDone: (focusBack: boolean) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const failureId = useId();
  const [failure, setFailure] = useState<string | null>(null);
  const busy = useRef(false);
  useLayoutEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);

  const focusStayed = () => {
    const active = document.activeElement;
    return active === null || active === document.body || active === field.current;
  };

  async function save(leaving: boolean) {
    if (busy.current) return;
    const text = (field.current?.value ?? "").trim();
    if (text === "" || text === name) {
      busy.current = true;
      onDone(!leaving);
      return;
    }
    busy.current = true;
    const outcome = await rename(text);
    if (outcome.ok) {
      onDone(!leaving && focusStayed());
      return;
    }
    busy.current = false;
    setFailure(outcome.failure.message);
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <input
        ref={field}
        aria-label="Folder name"
        aria-describedby={failure === null ? undefined : failureId}
        defaultValue={name}
        onChange={() => setFailure(null)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Enter") {
            event.preventDefault();
            void save(false);
          } else if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            busy.current = true;
            onDone(true);
          }
        }}
        onBlur={() => void save(true)}
        className="-my-px h-6 min-w-0 rounded-mark border border-line-strong bg-control px-1 text-ui font-medium text-primary outline-none"
      />
      <p
        id={failureId}
        role="alert"
        className="text-small text-error [overflow-wrap:anywhere] empty:hidden"
      >
        {failure}
      </p>
    </div>
  );
}
