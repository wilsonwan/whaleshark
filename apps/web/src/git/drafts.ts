/*
  What the user typed in each session's commit message field and has not committed. It is kept
  for the life of the page and never stored, as the composer's drafts are.
*/

const drafts = new Map<string, string>();

export function getCommitDraft(session: string): string {
  return drafts.get(session) ?? "";
}

export function setCommitDraft(session: string, text: string) {
  if (text) drafts.set(session, text);
  else drafts.delete(session);
}

/** Drops the drafts of sessions that no longer exist. */
export function dropMissingCommitDrafts(exists: (session: string) => boolean) {
  for (const session of drafts.keys()) if (!exists(session)) drafts.delete(session);
}

/** For tests: forgets every draft. */
export function resetCommitDrafts() {
  drafts.clear();
}
