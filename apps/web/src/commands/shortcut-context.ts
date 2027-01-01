import { layerVisible } from "../ui/dialog-open";
import { isInDesktopApp, onMac } from "./in-desktop";
import { fromPreview } from "./window-parts";

const previews = "[data-browser-pane], [data-visual], [data-visual-page]";
function visible(selector: string) {
  return (
    typeof document !== "undefined" &&
    [...document.querySelectorAll<HTMLElement>(selector)].some(
      (node) => layerVisible(node) && !node.closest('[aria-hidden="true"]'),
    )
  );
}

export function windowContext(isMessageBox: (focus: Element) => boolean, terminal?: boolean) {
  const forwarded = fromPreview();
  const focus = forwarded || typeof document === "undefined" ? null : document.activeElement;
  const inTerminal = terminal ?? !!focus?.matches("[data-terminal-input]");
  const inPreview = forwarded || (!inTerminal && !!focus?.closest(previews));
  const inComposer = !inTerminal && !!focus && isMessageBox(focus);
  const inTextField =
    !inTerminal &&
    (inComposer ||
      !!focus?.closest(
        'textarea, [contenteditable]:not([contenteditable="false"]), [role="textbox"], input:not([type]), input:is([type="text"],[type="search"],[type="email"],[type="url"],[type="tel"],[type="password"],[type="number"])',
      ));
  return {
    inTerminal,
    inPreview,
    inComposer,
    inTextField,
    terminalOpen: inTerminal || visible('[data-region="bottom"]'),
    previewOpen: inPreview || visible(previews),
    sidePanelOpen: visible('[data-region="tools"], [data-region="project"]'),
    modelPickerOpen: visible('[data-picker="model"][aria-expanded="true"]'),
    onMac: onMac(),
    inBrowser: !isInDesktopApp(),
    inDesktopApp: isInDesktopApp(),
  };
}
