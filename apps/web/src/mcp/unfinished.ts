import type { SessionSource } from "../sessions";
import type { Draft } from "./draft";

const drafts = new WeakMap<SessionSource, Draft>();

export const unfinishedServer = (source: SessionSource) => drafts.get(source);

export function keepUnfinishedServer(source: SessionSource, draft: Draft) {
  drafts.set(source, draft);
}

export function forgetUnfinishedServer(source: SessionSource) {
  drafts.delete(source);
}
