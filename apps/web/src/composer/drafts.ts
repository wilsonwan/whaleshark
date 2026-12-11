/*
  What the user typed in each session's composer and has not sent. It is kept for the life of
  the page and never stored, so it is not kept across restarts.
*/

const drafts = new Map<string, string>();

export function getDraft(session: string): string {
  return drafts.get(session) ?? "";
}

export function setDraft(session: string, text: string) {
  if (text) drafts.set(session, text);
  else drafts.delete(session);
}

/** Drops the drafts of sessions that no longer exist. */
export function dropMissingDrafts(exists: (session: string) => boolean) {
  for (const session of drafts.keys()) if (!exists(session)) drafts.delete(session);
}

/** For tests: forgets every draft. */
export function resetDrafts() {
  drafts.clear();
}
