import { useEffect, type RefObject } from "react";
import { takesFolders } from "../projects";
import { useFileDrop } from "./use-file-drop";

const dialog = '[role="dialog"]';

function ignoreFiles(event: DragEvent) {
  if (!event.dataTransfer?.types.includes("Files")) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = "none";
}

/**
 * Takes files and folders that are dropped anywhere on the dialog that `inside` is in, while it
 * `isOn`. With `takes`, what is dropped beside the dialog does nothing, and a folder never opens the
 * dialog for adding a folder. Gives whether files are over the dialog.
 */
export function useDialogDrop(
  inside: RefObject<HTMLElement | null>,
  { takes, isOn }: { takes: boolean; isOn: boolean },
  onDrop: Parameters<typeof useFileDrop>[2],
): boolean {
  useEffect(() => {
    const layer = inside.current?.closest(dialog)?.parentElement;
    if (!layer || !takes) return;
    layer.setAttribute(takesFolders, "");
    layer.addEventListener("dragover", ignoreFiles);
    layer.addEventListener("drop", ignoreFiles);
    return () => {
      layer.removeAttribute(takesFolders);
      layer.removeEventListener("dragover", ignoreFiles);
      layer.removeEventListener("drop", ignoreFiles);
    };
  }, [inside, takes]);
  return useFileDrop(inside, takes && isOn, onDrop, dialog) !== null;
}
