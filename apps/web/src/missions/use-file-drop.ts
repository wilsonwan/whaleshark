import { useEffect, useEffectEvent, useState, type RefObject } from "react";
import { takesFolders } from "../projects";
import { fromDrop } from "./chosen-files";

/** On the place where files that are dropped are pinned as well. */
export const pinsDropped = "data-pins-dropped";

const holdsFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes("Files");

/**
 * Takes files and folders of the computer that are dropped anywhere on the tab, or other `place`,
 * that `inside` is in. Gives that place while they are over it.
 */
export function useFileDrop(
  inside: RefObject<HTMLElement | null>,
  isOn: boolean,
  onDrop: (chosen: ReturnType<typeof fromDrop>, pins: boolean) => void,
  place = '[role="tabpanel"]',
): HTMLElement | null {
  const [over, setOver] = useState<HTMLElement | null>(null);
  const take = useEffectEvent(onDrop);
  useEffect(() => {
    const tab = inside.current?.closest<HTMLElement>(place);
    if (!tab || !isOn) return;
    const covered = () =>
      tab.getAttribute("role") === "dialog" &&
      tab.closest('[inert], [aria-hidden="true"], [data-nested-dialog-open]');
    function onDragOver(event: DragEvent) {
      if (!holdsFiles(event) || covered()) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer!.dropEffect = "copy";
      setOver(tab!);
    }
    function onDragLeave(event: DragEvent) {
      if (!(event.relatedTarget instanceof Node && tab!.contains(event.relatedTarget)))
        setOver(null);
    }
    function onDropped(event: DragEvent) {
      setOver(null);
      if (!holdsFiles(event) || covered()) return;
      event.preventDefault();
      event.stopPropagation();
      const { target } = event;
      take(
        fromDrop(event.dataTransfer!),
        target instanceof Element && !!target.closest(`[${pinsDropped}]`),
      );
    }
    tab.setAttribute(takesFolders, "");
    // A row that moves under the pointer as the files are let go is entered, but not dragged over.
    tab.addEventListener("dragenter", onDragOver);
    tab.addEventListener("dragover", onDragOver);
    tab.addEventListener("dragleave", onDragLeave);
    tab.addEventListener("drop", onDropped);
    return () => {
      setOver(null);
      tab.removeAttribute(takesFolders);
      tab.removeEventListener("dragenter", onDragOver);
      tab.removeEventListener("dragover", onDragOver);
      tab.removeEventListener("dragleave", onDragLeave);
      tab.removeEventListener("drop", onDropped);
    };
  }, [inside, isOn, place]);
  useEffect(() => {
    if (!over || over.getAttribute("role") !== "dialog") return;
    const end = () => setOver(null);
    const cancel = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      end();
    };
    const view = over.ownerDocument.defaultView;
    view?.addEventListener("keydown", cancel, true);
    view?.addEventListener("dragend", end);
    return () => {
      view?.removeEventListener("keydown", cancel, true);
      view?.removeEventListener("dragend", end);
    };
  }, [over]);
  return over;
}
