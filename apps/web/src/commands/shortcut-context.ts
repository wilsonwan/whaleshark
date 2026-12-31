import { currentView, getHistory } from "../history/history";
import { agentRunning, currentConversation } from "../sessions/current";
import { currentConversationId } from "../sessions/conversations";
import { layerVisible } from "../ui/dialog-open";
import { composerOf, isMessageBox } from "../composer/focus";
import { draftFor, newSessionKey, sessionDraft } from "../composer/drafts";
import { newMachine } from "../new-session/memory";
import { isInDesktopApp, onMac } from "./in-desktop";
import { fromPreview } from "./window-parts";
import type { Context } from "./conditions";

const previews = "[data-browser-pane], [data-visual], [data-visual-page]";
function visible(selector: string) {
  return (
    typeof document !== "undefined" &&
    [...document.querySelectorAll<HTMLElement>(selector)].some(
      (node) => layerVisible(node) && !node.closest('[aria-hidden="true"]'),
    )
  );
}

export function shortcutContext(terminal?: boolean): Context {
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
  const view = currentView(getHistory());
  const newSession = view.kind === "new";
  const current = currentConversation();
  const id = newSession ? newSessionKey : currentConversationId();
  const box = id === null ? null : composerOf(id);
  const draft = !box
    ? undefined
    : newSession
      ? draftFor(newSessionKey, newMachine())
      : current && sessionDraft(current.source, current.session.id);
  return {
    inTerminal,
    inPreview,
    inComposer,
    inTextField,
    terminalOpen: inTerminal || visible('[data-region="bottom"]'),
    previewOpen: inPreview || visible(previews),
    sidePanelOpen: visible('[data-region="tools"], [data-region="project"]'),
    modelPickerOpen: visible('[data-picker="model"][aria-expanded="true"]'),
    usageOpen: view.kind === "usage",
    agentRunning: !!current && agentRunning(current.session),
    composerEmpty: !!box && layerVisible(box) && box.value === "" && !draft?.occupied,
    newSession,
    onMac: onMac(),
    inBrowser: !isInDesktopApp(),
    inDesktopApp: isInDesktopApp(),
  };
}
