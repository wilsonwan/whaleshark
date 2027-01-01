import { sideChatListFeature } from "@whaleshark/protocol";
import {
  hasFeature,
  openedSession,
  showSessionPage,
  type Session,
  type SessionSource,
} from "../sessions";
import { newChatTab, showChatTab, type ChatTab } from "../side-chat";
import { sessionDraft, sideChatPrefix } from "./drafts";
import { joinExcerpts, type Excerpt } from "./excerpts";

/** What is written in a session's side chat and not sent. It outlasts the chat. */
export function sideChatDraft(
  source: SessionSource,
  session: Pick<Session, "id" | "project">,
  tab: ChatTab = "side-chat",
) {
  const draft = sessionDraft(
    source,
    sideChatPrefix + session.id + (tab === "side-chat" ? "" : "\n" + tab),
  );
  draft.belongsTo(session.project);
  return draft;
}

export function askInSideChat(source: SessionSource, session: Session, excerpt: Excerpt) {
  const tab = hasFeature(source.getConnection(), sideChatListFeature) ? newChatTab() : "side-chat";
  const openSideChat = () => showChatTab(tab);
  const draft = sideChatDraft(source, session, tab);
  draft.update({
    excerpts: joinExcerpts(draft.read().excerpts, [
      { kind: excerpt.kind, source: excerpt.source, text: excerpt.text },
    ]),
    failure: null,
  });
  if (openedSession()?.session.id === session.id) openSideChat();
  else {
    showSessionPage(source, session.id);
    requestAnimationFrame(openSideChat);
  }
}
