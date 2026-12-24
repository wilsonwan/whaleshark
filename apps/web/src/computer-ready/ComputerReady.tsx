import { useEffect, useRef } from "react";
import { currentView, useHistory } from "../history";
import { addedIsShown, useAddedComputer } from "../machines";
import { ready, useSourceState } from "../sessions";
import {
  closeComputerReady,
  focusAfterClose,
  openComputerReady,
  overlayOpen,
  useOverlays,
} from "../shell";
import { DialogFrame } from "../ui/Dialog";
import { ReadyPage } from "./ReadyPage";

/**
 * Opens the page of a computer that was added as soon as it is ready. It never covers what the
 * person went on to do: it waits until they are where computers are added, or do nothing else.
 */
function useOpensWhenReady(onFirst: () => void) {
  const added = useAddedComputer();
  const { machines } = useSourceState() ?? {};
  const overlays = useOverlays();
  const isStarting = currentView(useHistory()).kind === "start";
  const row = machines?.find(({ id }) => id === added?.machine);
  const isReady = row !== undefined && row.active && ready(row.connection);
  const mayOpen = added?.isFirst
    ? !overlayOpen() || overlays.settings === "connections"
    : overlays.settings === "connections";
  useEffect(() => {
    if (!added || !isReady || isStarting || !mayOpen) return;
    addedIsShown();
    if (added.isFirst) onFirst();
    openComputerReady(added.machine);
  }, [added, isReady, isStarting, mayOpen, onFirst]);
}

/** The page of a computer that was just added, over the app. */
export function ComputerReady({
  onFirst,
}: {
  /** Called when the page opens for the first computer, which it introduces the app with. */
  onFirst: () => void;
}) {
  useOpensWhenReady(onFirst);
  const { ready: machine } = useOverlays();
  const title = useRef<HTMLHeadingElement>(null);
  return (
    <DialogFrame
      open={machine !== null}
      onOpenChange={(open) => {
        if (!open) closeComputerReady();
      }}
      initialFocus={title}
      finalFocus={focusAfterClose}
      className="top-1/2 left-1/2 max-h-[calc(100dvh-48px)] w-130 max-w-[calc(100vw-48px)] -translate-1/2"
    >
      {machine !== null && (
        <ReadyPage machine={machine} from="ready" title={title} onDone={closeComputerReady} />
      )}
    </DialogFrame>
  );
}
