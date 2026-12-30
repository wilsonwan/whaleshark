import { useMemo } from "react";
import { plainText } from "../git";
import { Button } from "../ui/Button";
import { DialogClose } from "../ui/Dialog";
import { cleanPage, closedFrame } from "./closed-page";
import { hasPartsLeftOut } from "./left-out";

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
    <div role="region" aria-label={name} className="relative flex min-h-0 flex-1 flex-col">
      {hasLeftOut ? (
        <p className="px-2 py-1 text-muted">Scripts and linked files are left out.</p>
      ) : null}
      <iframe
        sandbox=""
        aria-label={name}
        srcDoc={frame}
        className="min-h-0 w-full flex-1 bg-white scheme-light"
      />
      {/* The sandbox keeps Escape from the dialog, so Tab leads from the page to a way out. */}
      {inDialog ? (
        <div className="absolute right-3 bottom-3 not-focus-within:sr-only">
          <DialogClose>
            <Button>Close file</Button>
          </DialogClose>
        </div>
      ) : null}
    </div>
  );
}
