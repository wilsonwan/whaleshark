import { useContext, useEffect, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import type { DesktopQuitKey, QuitHint as Hint } from "../desktop";
import { KeyCaps } from "../ui/KeyHint";
import { OwnWindowBody } from "../ui/own-window-body";

const keys = <KeyCaps keys="Ctrl+Q" />;
const words: Record<Hint, ReactNode> = {
  hold: <>Hold {keys} to quit, or press it twice</>,
  twice: <>Press {keys} twice to quit</>,
  release: "Let go to quit",
};

/** A manual popover lies over everything, also over an element in full screen. */
function lift(bar: HTMLElement | null) {
  bar?.togglePopover?.(true);
}

/** Says at the top of the window it stands in how Ctrl+Q quits, after the person pressed it. */
export function QuitHint({ quitKey }: { quitKey: DesktopQuitKey }) {
  const body = useContext(OwnWindowBody) ?? document.body;
  const [hint, setHint] = useState<Hint | null>(null);
  useEffect(() => quitKey.onHint(setHint), [quitKey]);
  return createPortal(
    <div role="status" aria-live="polite">
      {hint && (
        <p
          ref={lift}
          popover="manual"
          className="floating-layer pointer-events-none fixed inset-x-0 top-[calc(var(--bar-height)+--spacing(2))] bottom-auto mx-auto my-0 w-fit max-w-[calc(100%-1rem)] items-center gap-1.5 rounded-card px-3.5 py-2 text-ui open:flex"
        >
          {words[hint]}
        </p>
      )}
    </div>,
    body,
  );
}
