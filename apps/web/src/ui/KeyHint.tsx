import type { ReactNode } from "react";
import { cx } from "./classes";
import { capsOf } from "./key-caps";

export function KeyHint({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <kbd
      className={cx(
        "inline-flex shrink-0 items-center rounded-mark bg-control px-1.25 py-px",
        "font-code text-micro font-normal tracking-normal whitespace-nowrap text-muted normal-case",
        className,
      )}
    >
      {children}
    </kbd>
  );
}

/** A shortcut such as "Ctrl+Alt+B", with a cap for each key. */
export function KeyCaps({ keys }: { keys: string }) {
  return (
    <kbd className="inline-flex shrink-0 gap-1">
      {capsOf(keys).map((key) => (
        <KeyHint key={key} className="min-w-5 justify-center">
          {key}
        </KeyHint>
      ))}
    </kbd>
  );
}
