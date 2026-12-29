import { currentView, getHistory } from "../history";
import { closeSidebarOver, uncoverChat } from "../layout";
import {
  commandSource,
  conversationOf,
  coordinatorOf,
  currentConversationId,
  showOpenThread,
  threadSession,
} from "../sessions";
import { focusOnceShown } from "../ui/focus-once-shown";

function opened() {
  const view = currentView(getHistory());
  const source = commandSource();
  return source && view.kind === "mission" && view.thread !== undefined ? { source, view } : null;
}

export const hasOpenThread = () => opened() !== null;

/**
 * Puts the cursor into the chat from the open thread, and into the thread from anywhere else.
 * While the palette is open it has the focus itself, so there the last use counts.
 */
export function switchChatAndThread(
  boxOf: (session: string) => HTMLElement | null,
  isPaletteOpen: () => boolean,
) {
  const now = opened();
  if (!now) return;
  const thread = threadSession(now.source, now.view);
  const isInThread = isPaletteOpen()
    ? thread !== undefined && currentConversationId() === thread
    : !!document.activeElement?.closest("[data-thread-pane]");
  if (!isInThread) return showOpenThread();
  closeSidebarOver();
  uncoverChat();
  const chat = coordinatorOf(now.source, now.view);
  if (chat === undefined) return;
  requestAnimationFrame(() =>
    focusOnceShown(
      () => boxOf(chat) ?? conversationOf(chat) ?? undefined,
      () => hasOpenThread() && !isPaletteOpen(),
    ),
  );
}
