import { openedSession } from "../sessions/current";
import { showSession, type Session, type SessionSource } from "../sessions";
import { openSideChat } from "../side-chat";
import { sessionDraft, sideChatPrefix } from "./drafts";
import { joinExcerpts, type Excerpt } from "./excerpts";

/** What is written in a session's side chat and not sent. It outlasts the chat. */
export function sideChatDraft(source: SessionSource, session: Pick<Session, "id" | "project">) {
  const draft = sessionDraft(source, sideChatPrefix + session.id);
  draft.belongsTo(session.project);
  return draft;
}

export function askInSideChat(source: SessionSource, session: Session, excerpt: Excerpt) {
  const draft = sideChatDraft(source, session);
  draft.update({
    excerpts: joinExcerpts(draft.read().excerpts, [
      { kind: excerpt.kind, source: excerpt.source, text: excerpt.text },
    ]),
    failure: null,
  });
  if (openedSession()?.session.id === session.id) openSideChat();
  else {
    showSession(source, session.id);
    requestAnimationFrame(openSideChat);
  }
}
