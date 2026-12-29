import { useEffect } from "react";
import { shownComposer } from "../commands";
import type { View } from "../history";
import { dialogOpen } from "../ui/dialog-open";
import { focusPage } from "../ui/focus-page";
import { noteReturnedFocus } from "../ui/returned-focus";
import { takeSettingsInvoker } from "./overlays";

/** How many frames the focus waits for the control to be shown. */
const waitFrames = 90;
/** How many frames a chat has to draw its cards again, which it does when it is shown again. */
const redrawFrames = 15;

/** Whether nothing has the focus. The settings that are being closed do not count. */
function isFocusFree() {
  const active = document.activeElement;
  return !active || active === document.body || !!active.closest("[data-settings-page]");
}

const cards = () => [...document.querySelectorAll<HTMLElement>("[data-chat-card]")];

/** Finds the control that had the focus, or the card that it was in when that was drawn again. */
function finderOf(invoker: HTMLElement) {
  const card = invoker.closest<HTMLElement>("[data-chat-card]")?.dataset.chatCard;
  return {
    find: () =>
      invoker.isConnected ? invoker : cards().find(({ dataset }) => dataset.chatCard === card),
    mayComeBack: card !== undefined,
  };
}

function giveBack(invoker: HTMLElement) {
  const { find, mayComeBack } = finderOf(invoker);
  const isInDialog = !!invoker.closest('[role="dialog"]');
  let given: HTMLElement | undefined;
  let left = waitFrames;
  let gone = 0;
  let frame = 0;
  function look() {
    const control = find();
    const hasFocus = () => document.activeElement === control;
    if (!hasFocus()) {
      if (!isFocusFree() || (control && control === given)) return;
      if (dialogOpen() && !(control && isInDialog)) return;
      noteReturnedFocus(control ?? null);
      control?.focus();
    }
    if (hasFocus()) {
      given = control;
      left = Math.min(left, redrawFrames);
    }
    if (control ? left-- > 0 : mayComeBack && gone++ < redrawFrames)
      frame = requestAnimationFrame(look);
    else if (!hasFocus() && !dialogOpen()) focusPage(shownComposer());
  }
  look();
  return () => cancelAnimationFrame(frame);
}

/**
 * Gives the focus back to what had it before the settings opened, once the view that they covered
 * shows that again. When it is gone, the page gets the focus.
 */
export function useFocusAfterSettings(view: View) {
  useEffect(() => {
    const invoker = view.kind === "settings" ? null : takeSettingsInvoker();
    return invoker ? giveBack(invoker) : undefined;
  }, [view]);
}
