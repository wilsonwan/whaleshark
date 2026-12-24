import type { SessionSource } from "./data";
import type { Session } from "./model";

/** Calls `listed` once the source lists the session, or `gone` when it was removed. */
export function whenListed(
  source: SessionSource,
  id: string,
  listed: (session: Session) => void,
  gone: () => void,
): () => void {
  const find = () => source.getState()?.sessions.find((session) => session.id === id);
  const now = find();
  if (now) {
    listed(now);
    return () => {};
  }
  const stop = source.subscribe((change) => {
    if (change.removedSessions.includes(id)) {
      stop();
      gone();
      return;
    }
    const session = find();
    if (!session) return;
    stop();
    listed(session);
  });
  return stop;
}
