import { useMemo } from "react";
import { plainText } from "../git";
import { cleanPage, closedFrame } from "./closed-page";
import { hasPartsLeftOut } from "./left-out";

// The window can blur before activeElement points to the frame. Escape inside the sandbox
// cannot bubble to the dialog.
function keepDialogFocus(frame: HTMLIFrameElement | null) {
  if (!frame) return;
  const owner = frame.ownerDocument;
  const view = owner.defaultView!;
  let pending = 0;
  const refocus = () => {
    view.cancelAnimationFrame(pending);
    pending = view.requestAnimationFrame(() => {
      if (owner.activeElement === frame) frame.parentElement?.focus({ preventScroll: true });
    });
  };
  view.addEventListener("blur", refocus);
  frame.addEventListener("focus", refocus);
  return () => {
    view.cancelAnimationFrame(pending);
    view.removeEventListener("blur", refocus);
    frame.removeEventListener("focus", refocus);
  };
}

/** Shows an HTML file as a page that runs nothing, loads nothing and cannot leave its place. */
export function ClosedPage({
  path,
  text,
  inDialog,
}: {
  path: string;
  text: string;
  inDialog: boolean;
}) {
  const frame = useMemo(() => closedFrame(cleanPage(text)), [text]);
  const hasLeftOut = useMemo(() => hasPartsLeftOut(text), [text]);
  const name = `Page ${plainText(path)}`;
  return (
    <div
      role="region"
      aria-label={name}
      tabIndex={inDialog ? -1 : undefined}
      className="flex min-h-0 flex-1 flex-col"
    >
      {hasLeftOut ? (
        <p className="px-2 py-1 text-muted">Scripts and linked files are left out.</p>
      ) : null}
      <iframe
        ref={inDialog ? keepDialogFocus : undefined}
        tabIndex={inDialog ? -1 : undefined}
        sandbox=""
        aria-label={name}
        srcDoc={frame}
        className="min-h-0 w-full flex-1 bg-white scheme-light"
      />
    </div>
  );
}
