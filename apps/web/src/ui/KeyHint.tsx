import type { ReactNode } from "react";
import { cx } from "./classes";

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

const shortKeys: Record<string, string> = {
  Up: "↑",
  Down: "↓",
  Left: "←",
  Right: "→",
  PageUp: "PgUp",
  PageDown: "PgDn",
};

/** A shortcut such as "Ctrl+Alt+B", with a cap for each key. */
export function KeyCaps({ keys }: { keys: string }) {
  return (
    <kbd className="inline-flex shrink-0 gap-1">
      {keys.split(/\+(?=.)/).map((key) => (
        <KeyHint key={key} className="min-w-5 justify-center">
          {shortKeys[key] ?? key}
        </KeyHint>
      ))}
    </kbd>
  );
}
