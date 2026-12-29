import { dialogOpen } from "../ui/dialog-open";
import { focusPage } from "../ui/focus-page";
import { type Command, shownComposer } from "./registry";

/** How many frames to wait for what a command shows. */
const frames = 90;
/** After how many frames without any focus the page gets it. */
const lostFrames = 10;

const isLost = (element: Element | null) => element === null || element === document.body;

/**
 * After a command ran by its key: puts the focus where the command says once that is drawn, unless
 * it went somewhere else by then. When the command took away what had the focus, the page gets it.
 */
export function settleFocus({ focusAfter }: Pick<Command, "focusAfter">) {
  let before = document.activeElement;
  let left = frames;
  let lost = 0;
  function look() {
    const now = document.activeElement;
    if (dialogOpen() || (!isLost(now) && now !== before)) return;
    const target = focusAfter?.();
    target?.focus();
    if (target && document.activeElement === target) return;
    lost = isLost(document.activeElement) ? lost + 1 : 0;
    if (lost === lostFrames && focusPage(shownComposer())) before = document.activeElement;
    if (left-- > 0) requestAnimationFrame(look);
  }
  requestAnimationFrame(look);
}
