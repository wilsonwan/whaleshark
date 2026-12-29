import { useCallback } from "react";
import { isTaken, showSession, shownAs, type Session, useConnection, useSource } from "../sessions";
import { sessionDraft } from "./drafts";
import type { Excerpt } from "./excerpts";
import {
  coversChat,
  getLayout,
  pageCovered,
  projectOnPage,
  sessionCovered,
  toolsOverlay,
  uncoverChat,
} from "../layout";
import { currentView, getHistory } from "../history";
import { hideToolsPane, setToolsWide } from "../shell";
import { composerOf, focusComposer } from "./focus";
import { putInBox, type Asked } from "./comment";

/**
  Puts words into a message box, and the person too. With `comment` the person comments on the
  words instead, where asking leaves them in view.
*/
export type Ask = (excerpt: Excerpt, comment?: (asked: Asked) => void) => void;

/** Whether something lies over the conversation, which asking closes. */
function closesOnAsk(shown: ReturnType<typeof shownAs>) {
  const project = projectOnPage();
  if (shown === "chat" && project !== null && coversChat(project)) return true;
  return currentView(getHistory()).kind === "mission" ? pageCovered() : sessionCovered();
}

/** Puts words beside the message of a session and the person in its box, or null when that cannot be. */
export function useAsk(session: Session | null): Ask | null {
  const source = useSource();
  const connection = useConnection();
  const canAsk =
    session?.archivedAt === null &&
    (!source.forMachine || connection.source !== "server" || connection.live);
  const id = session?.id;
  const ask = useCallback(
    (excerpt: Excerpt, comment?: (asked: Asked) => void) => {
      if (id === undefined) return;
      const field = composerOf(id);
      if (field?.readOnly || field?.disabled) return;
      const draft = sessionDraft(source, id);
      if (draft.read().taking) return;
      const asked = putInBox(draft, id, excerpt);
      document.getSelection()?.removeAllRanges();
      if (field && isTaken(id)) return comment ? comment(asked) : field.focus();
      if (comment && field && !field.closest("[inert]") && !closesOnAsk(shownAs(source, id)))
        return comment(asked);
      if (!field || shownAs(source, id) === "thread") showSession(source, id);
      if (shownAs(source, id) === "chat") uncoverChat();
      else if (currentView(getHistory()).kind !== "mission") {
        setToolsWide(false);
        if (toolsOverlay(getLayout().window)) hideToolsPane();
      }
      if (field && !field.closest("[inert]")) field.focus();
      else requestAnimationFrame(() => focusComposer(id));
    },
    [id, source],
  );
  return canAsk ? ask : null;
}
