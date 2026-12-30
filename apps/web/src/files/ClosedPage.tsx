import { useLayoutEffect, useMemo, useState } from "react";
import { plainText } from "../git";
import { cx } from "../ui/classes";
import { cleanPage, closedFrame, pageDocument } from "./closed-page";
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
  const page = useMemo(() => cleanPage(text), [text]);
  const frame = useMemo(() => closedFrame(page), [page]);
  const hasLeftOut = useMemo(() => hasPartsLeftOut(text), [text]);
  const [root, setRoot] = useState<HTMLElement>();
  const [height, setHeight] = useState<number>();
  // The sandboxed preview has an opaque origin. Measure a non-interactive copy so the
  // dialog can scroll the entire frame without sending keyboard focus into it.
  useLayoutEffect(() => {
    if (!root) return;
    const measure = () => {
      const { scrollHeight, clientHeight } = root;
      setHeight(scrollHeight > clientHeight ? scrollHeight : root.offsetHeight);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(root);
    observer.observe(root.ownerDocument.body);
    return () => observer.disconnect();
  }, [root]);
  const name = `Page ${plainText(path)}`;
  return (
    <div
      role="region"
      aria-label={name}
      tabIndex={inDialog ? 0 : undefined}
      className={cx(
        "flex min-h-0 flex-1 flex-col",
        inDialog && "relative overflow-auto overscroll-contain",
      )}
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
        style={{ minHeight: height }}
        className="min-h-0 w-full flex-1 bg-white scheme-light"
      />
      {inDialog && (
        <iframe
          inert
          aria-hidden="true"
          tabIndex={-1}
          sandbox="allow-same-origin"
          srcDoc={pageDocument(page)}
          onLoad={(event) => setRoot(event.currentTarget.contentDocument?.documentElement)}
          className="invisible absolute inset-0 size-full scheme-light"
        />
      )}
    </div>
  );
}
