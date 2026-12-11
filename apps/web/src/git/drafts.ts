const drafts = new Map<string, string>();

export function getCommitDraft(session: string): string {
  return drafts.get(session) ?? "";
}

export function setCommitDraft(session: string, text: string) {
  if (text) drafts.set(session, text);
  else drafts.delete(session);
}

export function dropMissingCommitDrafts(exists: (session: string) => boolean) {
  for (const session of drafts.keys()) if (!exists(session)) drafts.delete(session);
}

export function resetCommitDrafts() {
  drafts.clear();
}
