import { composerOf } from "../composer/focus";
import { currentView, getHistory } from "../history/history";
import { closeSidebarOver, uncoverChat } from "../layout";
import {
  commandSource,
  conversationOf,
  coordinatorOf,
  currentConversationId,
  showOpenThread,
  threadSession,
} from "../sessions";
import { getOverlays } from "../shell/overlays";
import { focusOnceShown } from "../ui/focus-once-shown";

function opened() {
  const view = currentView(getHistory());
  const source = commandSource();
  return source && view.kind === "mission" && view.thread !== undefined ? { source, view } : null;
}

export const hasOpenThread = () => opened() !== null;

const boxOf = (session: string | undefined) =>
  session === undefined ? null : (composerOf(session) ?? conversationOf(session));

/** Whether the person is in the thread. The palette has the focus itself, so there the last use counts. */
function isInThread(session: string | undefined) {
  if (getOverlays().palette) return session !== undefined && currentConversationId() === session;
  return !!document.activeElement?.closest("[data-thread-pane]");
}

/** Puts the cursor into the chat from the open thread, and into the thread from anywhere else. */
export function switchChatAndThread() {
  const now = opened();
  if (!now) return;
  const chat = coordinatorOf(now.source, now.view);
  if (!isInThread(threadSession(now.source, now.view))) return showOpenThread();
  closeSidebarOver();
  uncoverChat();
  requestAnimationFrame(() =>
    focusOnceShown(
      () => boxOf(chat) ?? undefined,
      () => hasOpenThread() && !getOverlays().palette,
    ),
  );
}
