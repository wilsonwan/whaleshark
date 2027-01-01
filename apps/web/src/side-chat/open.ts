import type { ChatTab } from "./list";
import type { AgentCapabilities, Session } from "../sessions";
import { showToolsTab } from "../shell";

let focusWanted = false;

export const canHaveSideChat = (session: Session, { sideChat }: AgentCapabilities) =>
  sideChat && session.archivedAt === null;

/** The message box of the side chat, while it is drawn. */
export const sideChatField = () =>
  document.querySelector<HTMLTextAreaElement>("[data-side-chat] textarea");

/** Shows the side chat of the open session, ready to write in. */
export function openSideChat() {
  showChatTab("side-chat:resume");
}

export function showChatTab(tab: ChatTab) {
  showToolsTab(tab);
  focusWanted = true;
  const field = sideChatField();
  if (field) field.focus();
}

/** Whether the side chat was opened to write in. Says so once. */
export function takeFocusWanted() {
  const wanted = focusWanted;
  focusWanted = false;
  return wanted;
}
