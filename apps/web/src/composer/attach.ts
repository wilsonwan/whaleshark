import { useCallback } from "react";
import { useCapabilities } from "../new-session";
import { type Session, useConnection, useSource } from "../sessions";
import { addFiles } from "./attachments";
import { sessionDraft } from "./drafts";
import { focusComposer } from "./focus";

/**
 * Attaches a file from elsewhere in the app to the message of a session, or null when that cannot
 * be. The message box tells why a file did not come: `missing` when the promise rejects.
 */
export function useAttach(
  session: Session,
): ((file: Promise<File>, missing: string) => Promise<void>) | null {
  const source = useSource();
  const connection = useConnection();
  const capabilities = useCapabilities(source, session.agent);
  const canAttach =
    session.archivedAt === null &&
    capabilities.images &&
    (!source.forMachine || connection.source !== "server" || connection.live);
  const { id } = session;
  const attach = useCallback(
    async (file: Promise<File>, missing: string) => {
      const draft = sessionDraft(source, id);
      const taken = await file.catch(() => null);
      if (draft.read().taking) return;
      const failure = taken ? addFiles(source, draft, [taken], capabilities) : missing;
      draft.update({ failure: failure || null });
      if (taken) focusComposer(id, "end");
    },
    [source, id, capabilities],
  );
  return canAttach ? attach : null;
}
