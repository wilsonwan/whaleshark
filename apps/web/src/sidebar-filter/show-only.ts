import { useSyncExternalStore } from "react";
import type { Families, Session } from "../sessions";

export type ShowOnlyKind = "projects" | "computers" | "agents";

/** What the list of sessions is limited to. An empty set sets no limit. */
export interface ShowOnly {
  /** By name, so that one choice covers the same project on several computers. */
  projects: ReadonlySet<string>;
  /** By id. */
  computers: ReadonlySet<string>;
  /** By name. */
  agents: ReadonlySet<string>;
  /** Only sessions that are unread or need the person. */
  waiting: boolean;
}

const none: ReadonlySet<string> = new Set();
const everything: ShowOnly = {
  projects: none,
  computers: none,
  agents: none,
  waiting: false,
};

let chosen = everything;
const listeners = new Set<() => void>();

/** Kept until the window closes. */
export function chooseShowOnly(next: Partial<ShowOnly>) {
  chosen = { ...chosen, ...next };
  for (const listener of listeners) listener();
}

export function resetShowOnly() {
  chooseShowOnly(everything);
}

function watch(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
const read = () => chosen;

export function useChosen() {
  return useSyncExternalStore(watch, read, read);
}

export const limited = ({ projects, computers, agents, waiting }: ShowOnly) =>
  projects.size > 0 || computers.size > 0 || agents.size > 0 || waiting;

export function toggled(names: ReadonlySet<string>, name: string): ReadonlySet<string> {
  const next = new Set(names);
  if (!next.delete(name)) next.add(name);
  return next;
}

const allows = (names: ReadonlySet<string>, name: string | undefined) =>
  names.size === 0 || (name !== undefined && names.has(name));

/**
  The rows the limit leaves, in their order. A session stays with its subagents when one of them
  matches. One that needs the person and the open one always stay.
*/
export function matching(
  rows: readonly Session[],
  only: ShowOnly,
  {
    tree,
    projects,
    openId,
  }: { tree: Families; projects: ReadonlyMap<string, string>; openId: string | null },
): readonly Session[] {
  if (!limited(only)) return rows;
  const rootOf = (row: Session) => tree.paths.get(row.id)?.parents.at(-1)?.id ?? row.id;
  const stays = (row: Session) =>
    row.state === "needs-you" ||
    row.id === openId ||
    (allows(only.projects, projects.get(row.project)) &&
      allows(only.computers, row.machine) &&
      allows(only.agents, row.agentName) &&
      (!only.waiting || row.unread));
  const roots = new Set(rows.filter(stays).map(rootOf));
  return rows.filter((row) => roots.has(rootOf(row)));
}
