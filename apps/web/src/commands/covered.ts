import { currentView, getHistory } from "../history";
import { overlayOpen } from "../shell";
import { dialogOpen, menuOpen } from "../ui/dialog-open";

/** Whether a dialog, a menu, the palette or Getting started lies over the page. */
export const isCovered = () =>
  overlayOpen() || dialogOpen() || menuOpen() || currentView(getHistory()).kind === "start";
