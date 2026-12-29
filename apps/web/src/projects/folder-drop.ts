import { useEffect } from "react";
import { folderBoxAt } from "../composer";
import type { Desktop } from "../desktop";
import { ready, type SessionSource } from "../sessions";
import { openAddProject } from "../shell";

/** On an element that does something itself with the folders that are dropped on it. */
export const takesFolders = "data-takes-folders";

/** The element that takes a drop itself, or null for the window to handle it. */
export function dropOwner(target: EventTarget | null) {
  if (!(target instanceof Node)) return null;
  const at = target instanceof Element ? target : target.parentElement;
  return at?.closest(`[${takesFolders}]`) ?? at?.closest("[data-conversation]") ?? null;
}

export function includesFolder({ items }: DataTransfer) {
  return !!items && Array.from(items).some((item) => item.webkitGetAsEntry?.()?.isDirectory);
}

export function useFolderDrop(
  desktop: Desktop,
  source: SessionSource,
  open: string,
  notice: (message?: string) => void,
) {
  useEffect(() => {
    function preventNavigation(event: DragEvent) {
      if (event.dataTransfer?.types?.includes("Files")) event.preventDefault();
    }
    function drop(event: DragEvent) {
      const transfer = event.dataTransfer;
      if (!transfer || dropOwner(event.target) || !includesFolder(transfer)) return;
      event.preventDefault();
      const box = folderBoxAt(event.target);
      if (box) return box.drop(transfer.files, desktop);
      const state = source.getState();
      const row =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>("[data-row-item]")
          : null;
      const machine = row
        ? state?.sessions.find((session) => session.id === row.dataset.session)?.machine
        : open;
      if (
        !desktop.droppedPath ||
        desktop.localServer === false ||
        machine !== "local" ||
        (state?.filter && state.filter !== "local") ||
        !ready((source.forMachine?.("local") ?? source).getConnection())
      )
        return notice("Drop a folder on this computer in the desktop app.");
      const file = transfer.files[0];
      if (!file || transfer.files.length !== 1)
        return notice("Drop one folder at a time, without files.");
      void desktop
        .droppedPath(file)
        .catch(() => "")
        .then((path) => {
          if (!path) return notice("The folder path could not be read.");
          notice();
          openAddProject("elsewhere", "local", { path });
        });
    }
    window.addEventListener("dragover", preventNavigation, true);
    window.addEventListener("drop", preventNavigation);
    window.addEventListener("drop", drop, true);
    return () => {
      window.removeEventListener("dragover", preventNavigation, true);
      window.removeEventListener("drop", preventNavigation);
      window.removeEventListener("drop", drop, true);
    };
  }, [desktop, source, open, notice]);
}
