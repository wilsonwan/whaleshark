import type { KeyboardEvent } from "react";
import { moveDialogOpen } from "../worktrees/move-command";
import { overlayOpen } from "../shell/overlays";
export function blockedKey(e: KeyboardEvent) {
  return (
    e.repeat ||
    e.nativeEvent.isComposing ||
    overlayOpen() ||
    moveDialogOpen() ||
    !!document.querySelector('[role="dialog"]:not([data-ending-style])')
  );
}

export function formKey(e: KeyboardEvent, submit: () => void, dismiss: () => void) {
  if (blockedKey(e)) return;
  if (e.key === "Escape") {
    e.preventDefault();
    e.stopPropagation();
    dismiss();
  }
  if (
    e.ctrlKey &&
    e.key === "Enter" &&
    (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement)
  ) {
    e.preventDefault();
    submit();
  }
}
