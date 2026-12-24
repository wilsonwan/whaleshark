import { useCallback } from "react";
import { type Session, useConnection, useSource } from "../sessions";
import { sessionDraft } from "./drafts";
import { type Excerpt, joinExcerpts } from "./excerpts";
import { composerOf } from "./focus";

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
      const field = id !== undefined && composerOf(id);
      if (!field || field.readOnly || field.disabled) return;
      const draft = sessionDraft(source, id);
      if (draft.read().taking) return;
      draft.update({ excerpts: joinExcerpts(draft.read().excerpts, [excerpt]), failure: null });
      document.getSelection()?.removeAllRanges();
      field.focus();
    },
    [id, source],
  );
  return canAsk ? ask : null;
}
