import type { SessionSource, SourceMachine } from "../sessions";
import type { Draft } from "./draft";

interface Unfinished {
  draft: Draft;
  hub?: string;
  local?: Pick<SourceMachine, "id" | "serverId" | "name">;
  computers: string[] | null;
}

const drafts = new WeakMap<SessionSource, Unfinished>();

export const unfinishedServer = (source: SessionSource) => drafts.get(source);

export function keepUnfinishedServer(source: SessionSource, draft: Unfinished) {
  drafts.set(source, draft);
}

export function forgetUnfinishedServer(source: SessionSource) {
  drafts.delete(source);
}
