import { families, ownerOf, type Session, useFromSource } from "../sessions";

/** Whether the session belongs to a project: as its chat, as a thread, or as a subagent of one. */
export const useIsInProject = (session: Session) =>
  useFromSource((state) => ownerOf(session, families(state?.sessions))?.kind === "mission");
