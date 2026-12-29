import { useCallback } from "react";
import { isTaken, showSession, shownAs, type Session, useConnection, useSource } from "../sessions";
import { sessionDraft } from "./drafts";
import { type Excerpt, joinExcerpts } from "./excerpts";
import { getLayout, toolsOverlay, uncoverChat } from "../layout";
import { currentView, getHistory } from "../history";
import { hideToolsPane, setToolsWide } from "../shell";
import { composerOf, focusComposer } from "./focus";

/** Puts words beside the message of a session and the person in its box, or null when that cannot be. */
export function useAsk(session: Session | null): ((excerpt: Excerpt) => void) | null {
  const source = useSource();
  const connection = useConnection();
  const canAsk =
    session?.archivedAt === null &&
    (!source.forMachine || connection.source !== "server" || connection.live);
  const id = session?.id;
  const ask = useCallback(
    (excerpt: Excerpt) => {
      if (id === undefined) return;
      const field = composerOf(id);
      if (field?.readOnly || field?.disabled) return;
      const draft = sessionDraft(source, id);
      if (draft.read().taking) return;
      draft.update({ excerpts: joinExcerpts(draft.read().excerpts, [excerpt]), failure: null });
      document.getSelection()?.removeAllRanges();
      if (field && isTaken(id)) return field.focus();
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
