import { useSyncExternalStore } from "react";
import type { Families, Session } from "../sessions";
import { readKept, updateKept, writeKept, type AgentPlace, type Kept } from "./kept";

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

function change(next: Partial<ShowOnly>) {
  chosen = { ...chosen, ...next };
  for (const listener of listeners) listener();
}

/** Kept on this device for the next window. */
export function chooseShowOnly(next: Partial<ShowOnly>, sessions: readonly Named[] = []) {
  if (next.agents) {
    for (const row of sessions) {
      if (next.agents.has(row.agentName) && !chosen.agents.has(row.agentName))
        chosenAmong.set(keyOf(row), row.agentName);
    }
  }
  change(next);
  writeKept(toKeep());
}

export function resetShowOnly() {
  chooseShowOnly(everything);
}

type Named = Pick<Session, "machine" | "agent" | "agentName" | "namedById">;
const keyOf = ({ machine, agent }: Named) => JSON.stringify([machine, agent] satisfies AgentPlace);

/** The name of each agent since the first agent was chosen. */
let chosenAmong = new Map<string, string>();
/** The agents that a window before this one named, until their computer names them here. */
const notNamedYet = new Set<string>();

function toKeep(): Kept | null {
  if (!limited(chosen)) return null;
  return {
    projects: [...chosen.projects],
    computers: [...chosen.computers],
    agents: [...chosen.agents].map((name) => ({
      name,
      of: [...chosenAmong].flatMap(([key, had]) =>
        had === name ? [JSON.parse(key) as AgentPlace] : [],
      ),
    })),
    waiting: chosen.waiting,
  };
}

/** Starts with what the last window left. */
export function initShowOnly() {
  const kept = readKept();
  const named = (kept?.agents ?? []).flatMap(({ name, of }) =>
    of.map((place) => [JSON.stringify(place), name] as const),
  );
  chosenAmong = new Map(named);
  notNamedYet.clear();
  for (const key of chosenAmong.keys()) notNamedYet.add(key);
  change(
    kept
      ? {
          projects: new Set(kept.projects),
          computers: new Set(kept.computers),
          agents: new Set(kept.agents.map(({ name }) => name)),
          waiting: kept.waiting,
        }
      : everything,
  );
}

/** Until a computer has sent the names of its agents, the id of an agent stands for its name. */
const lacksName = (row: Named) => !row.namedById && row.agentName === row.agent;

/** Moves a chosen name of an agent to the name its sessions have now. */
export function followAgentNames(sessions: readonly Named[]) {
  if (chosen.agents.size === 0) {
    chosenAmong = new Map();
    notNamedYet.clear();
    return;
  }
  const now = new Map(chosenAmong);
  const pending = new Set([...notNamedYet].map((key) => chosenAmong.get(key)));
  for (const session of sessions) {
    if (lacksName(session)) continue;
    const key = keyOf(session);
    if (pending.has(session.agentName) && !allows(chosen.agents, chosenAmong.get(key))) continue;
    now.set(key, session.agentName);
    notNamedYet.delete(key);
  }
  const agents = new Set(
    [...chosen.agents].flatMap((name) => {
      const moved = [...chosenAmong].flatMap(([key, had]) => (had === name ? now.get(key)! : []));
      return moved.length > 0 ? moved : name;
    }),
  );
  chosenAmong = now;
  const isSame =
    agents.size === chosen.agents.size && [...agents].every((name) => chosen.agents.has(name));
  if (!isSame) change({ agents });
  updateKept(toKeep());
}

/** Takes the computers out of the limit that are not among the connections any more. */
export function dropMissingComputers(connections: ReadonlySet<string>) {
  const computers = [...chosen.computers].filter((id) => connections.has(id));
  if (computers.length === chosen.computers.size) return;
  change({ computers: new Set(computers) });
  updateKept(toKeep());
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

const agentOf = (row: Session) => (lacksName(row) ? chosenAmong.get(keyOf(row)) : row.agentName);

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
      allows(only.agents, agentOf(row)) &&
      (!only.waiting || row.unread));
  const roots = new Set(rows.filter(stays).map(rootOf));
  return rows.filter((row) => roots.has(rootOf(row)));
}
